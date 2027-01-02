import { useCopy, useFormatter } from "@keel-kit/copy/react";
import { type AudienceSlide, adjustSlidePosition, type SlidePosition } from "@keel-kit/documents";
import {
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
  useLayoutEffect,
  useRef,
} from "react";
import { slideArtCopy } from "./slide-art-copy.ts";

export { slideArtCopy };

export interface SlideArtProps {
  slide: AudienceSlide;
  /** Deck heading. */
  title: string;
  /** Zero-based slide number. */
  index: number;
  count: number;
  onPosition?: (position: SlidePosition) => void;
  onField?: (field: "title" | "body") => void;
  onProblem?: (problem: "overflow" | "overlap" | null) => void;
}

type Graphic = AudienceSlide["graphic"];

function Plot({ graphic: { kind, points }, wide }: { graphic: Graphic; wide: boolean }) {
  const format = useFormatter();
  const max = points.reduce((top, { value }) => Math.max(top, value), 0);
  const fraction = (value: number) => (max ? value / max : 0);
  if (kind === "question") {
    return (
      <svg aria-hidden="true" viewBox="0 0 360 270">
        <circle cx="180" cy="135" r="127" fill="var(--slide-honey)" />
        <text
          x="180"
          y="204"
          fontWeight="650"
          fontSize="203"
          textAnchor="middle"
          fill="var(--slide-night)"
        >
          ?
        </text>
      </svg>
    );
  }
  if (kind === "capacity") {
    // Each tile represents two percent. Keep the two exact amounts in the legend.
    const cols = wide ? 25 : 10;
    const width = cols * 36;
    const first = fraction(points[0]?.value ?? 0);
    const total = first + fraction(points[1]?.value ?? 0);
    const used = total ? Math.round((50 * first) / total) : 0;
    return (
      <svg aria-hidden="true" viewBox={`0 0 ${width} ${wide ? 157 : 263}`}>
        {Array.from({ length: 50 }, (_, i) => (
          <rect
            key={i}
            x={(i % cols) * 36 + 1}
            y={Math.floor(i / cols) * 36 + 1}
            rx="4"
            width="30"
            height="30"
            fill={i < used ? "var(--slide-sea)" : "var(--slide-honey)"}
            opacity={total ? 1 : 0.2}
          />
        ))}
        {points.map(({ label, value }, i) => (
          <g key={i} transform={`translate(${(i * width) / 2} ${wide ? 113 : 217})`}>
            <rect
              width="15"
              height="15"
              fill={i === 0 ? "var(--slide-sea)" : "var(--slide-honey)"}
            />
            <text
              x="22"
              y="14"
              data-width={width / 2 - 28}
              fontWeight="560"
              fontSize={wide ? 24 : 18}
            >
              {format.count(value)} {label}
            </text>
          </g>
        ))}
      </svg>
    );
  }
  if (kind === "bars") {
    const width = wide ? 720 : 408;
    const row = wide ? 63 : 101;
    return (
      <svg aria-hidden="true" viewBox={`0 0 ${width} ${row * points.length + 4}`}>
        {points.map(({ label, value }, i) => {
          const length = (width - 125) * fraction(value);
          return (
            <g key={i} transform={`translate(0 ${i * row + 4})`}>
              <text y={wide ? 32 : 48} data-width="67" fontSize={wide ? 22 : 24} fontWeight="550">
                {label}
              </text>
              <rect
                x="73"
                y={wide ? 9 : 20}
                width={length}
                height={wide ? 31 : 40}
                fill={`var(--slide-bar-${i % 3})`}
              />
              <text
                x={82 + length}
                y={wide ? 32 : 48}
                data-width={width - 82 - length}
                fontSize="22"
                fontWeight="660"
              >
                {format.count(value)}
              </text>
            </g>
          );
        })}
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" viewBox={`0 0 ${points.length * 121 + 17} 320`}>
      {points.map(({ value }, i) => {
        const h = fraction(value) * 199;
        const paint = `--slide-column-${i % 3}`;
        return (
          <g key={i} transform={`translate(${66 + 121 * i} ${281 - 6 * (i % 3)})`}>
            <path
              d="M-65 5L0 38 66 4"
              fill="none"
              stroke="var(--slide-mint)"
              opacity=".25"
              strokeDasharray="3 5"
            />
            <path d={`M-55 -28 L0 0 0 -${h} -55 -${h + 28}Z`} fill={`var(${paint})`} />
            <path d={`M0 0 L55 -28 55 -${h + 28} 0 -${h}Z`} fill={`var(${paint}-shade)`} />
            <path
              d={`M-55 -${h + 28} L0 -${h + 56} 55 -${h + 28} 0 -${h}Z`}
              fill={`var(${paint}-top)`}
            />
            {Array.from({ length: Math.floor(h / 28) }, (_, j) => (
              <path
                key={j}
                transform={`translate(0 -${28 * (j + 1)})`}
                fill="none"
                stroke="var(--slide-night)"
                strokeOpacity=".44"
                strokeWidth="1.5"
                d="M-55 -28L0 0 55 -28"
              />
            ))}
          </g>
        );
      })}
    </svg>
  );
}

// The artwork uses units of 1% of page width. Store all coordinates in percentages of their own axis.
function initialBox({ layout, graphic }: AudienceSlide): SlidePosition {
  if (layout === "focus") return { x: 6, y: (25 * 16) / 9, w: 88, h: (22 * 16) / 9 };
  const cover = graphic.kind === "columns";
  return {
    x: layout === "flip" ? 6 : 52,
    y: ((cover ? 10 : 11) * 16) / 9,
    w: 42,
    h: ((cover ? 36 : 34) * 16) / 9,
  };
}

function bounds({ x, y, w, h }: SlidePosition): CSSProperties {
  return { left: x + "%", top: y + "%", width: w + "%", height: h + "%" };
}

const commands = [
  ["ArrowLeft", "←", -1, 0, 1],
  ["ArrowRight", "→", 1, 0, 1],
  ["ArrowUp", "↑", 0, -1, 1],
  ["ArrowDown", "↓", 0, 1, 1],
  ["shrink", "−", 0, 0, 0.95],
  ["enlarge", "+", 0, 0, 1.05],
] as const;

interface Drag {
  id: number;
  resize: boolean;
  x: number;
  y: number;
  page: DOMRect;
  start: SlidePosition;
  next?: SlidePosition;
}

/** One pointer gesture commits one position. Lost capture or a cancellation restores the draft. */
function useAdjustment(box: SlidePosition, commit: SlideArtProps["onPosition"]) {
  const drag = useRef<Drag | null>(null);
  const corner = useRef<HTMLSpanElement>(null);
  const adjust = ([, , x, y, scale]: (typeof commands)[number], step = 1) =>
    commit?.(adjustSlidePosition(box, x * step, y * step, scale));
  function finish(e: PointerEvent<HTMLSpanElement>, save: boolean) {
    const current = drag.current;
    if (current?.id !== e.pointerId) return;
    drag.current = null;
    Object.assign(e.currentTarget.style, bounds(box));
    if (save && current.next) commit?.(current.next);
  }
  return {
    corner,
    adjust,
    events: commit && {
      tabIndex: 0,
      onPointerDown(e: PointerEvent<HTMLSpanElement>) {
        const page = e.currentTarget.parentElement?.getBoundingClientRect();
        if (!page?.width || !page.height || e.button !== 0 || drag.current) return;
        e.currentTarget.focus({ preventScroll: true });
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = {
          id: e.pointerId,
          resize: e.target === corner.current,
          x: e.clientX,
          y: e.clientY,
          page,
          start: box,
        };
      },
      onPointerMove(e: PointerEvent<HTMLSpanElement>) {
        const current = drag.current;
        if (current?.id !== e.pointerId) return;
        const { x, y, start, page, resize } = current;
        if (!current.next && Math.hypot(e.clientX - x, e.clientY - y) < 3) return;
        const dx = ((e.clientX - x) * 100) / page.width;
        const dy = ((e.clientY - y) * 100) / page.height;
        current.next = resize
          ? adjustSlidePosition(start, 0, 0, 1 + (dx / start.w + dy / start.h) / 2)
          : adjustSlidePosition(start, dx, dy);
        Object.assign(e.currentTarget.style, bounds(current.next));
      },
      onPointerUp: (e: PointerEvent<HTMLSpanElement>) => finish(e, true),
      onLostPointerCapture: (e: PointerEvent<HTMLSpanElement>) => finish(e, false),
      onPointerCancel: (e: PointerEvent<HTMLSpanElement>) => finish(e, false),
      onKeyDown(e: KeyboardEvent<HTMLSpanElement>) {
        if (e.altKey || e.ctrlKey || e.metaKey || drag.current) return;
        const action = commands.find(
          ([key, symbol]) =>
            key === e.key ||
            symbol === e.key ||
            (e.key === "=" && key === "enlarge") ||
            (e.key === "-" && key === "shrink"),
        );
        if (!action) return;
        e.preventDefault();
        e.stopPropagation();
        adjust(action, e.shiftKey ? 4 : 1);
      },
    },
  };
}

/** Self-contained so a print host can run the same layout pass on static artwork. */
export function fitSlideArtwork(text?: HTMLElement, figure?: HTMLElement): void {
  const areas = text ? [text] : document.querySelectorAll<HTMLElement>(".ui-slide-text");
  for (const area of areas) {
    const plot = figure ?? area.parentElement?.querySelector<HTMLElement>(".ui-slide-figure");
    const words = area.firstElementChild;
    if (!plot || !words || !area.clientWidth) continue;
    const scale = Math.min(
      1,
      area.clientHeight / Math.max(1, words.scrollHeight),
      area.clientWidth / Math.max(1, words.scrollWidth),
    );
    area.style.setProperty("--slide-text-scale", String(scale));
    // SVG text has no line wrapping. Only condense a label wider than its reserved space.
    plot.querySelectorAll<SVGTextElement>("text[data-width]").forEach((label) => {
      label.removeAttribute("textLength");
      const width = Number(label.dataset.width);
      if (label.getComputedTextLength() > width) {
        label.setAttribute("lengthAdjust", "spacingAndGlyphs");
        label.setAttribute("textLength", String(width));
      }
    });
  }
}

/** Keep the complete slide visible in every view while reporting its unscaled fit to the editor. */
export function observeSlideFit(
  area: HTMLElement,
  plot: HTMLElement,
  onProblem?: SlideArtProps["onProblem"],
): () => void {
  const words = area.firstElementChild;
  function fit() {
    if (!words || !area.clientWidth) return;
    fitSlideArtwork(area, plot);
    if (!onProblem || !plot.hasAttribute("tabindex")) area.removeAttribute("data-overflow");
    if (!onProblem) return;
    const a = area.getBoundingClientRect();
    const b = plot.getBoundingClientRect();
    const overlap =
      a.right > b.left + 1 && a.left < b.right - 1 && a.bottom > b.top + 1 && a.top < b.bottom - 1;
    const overflow =
      words.scrollHeight > area.clientHeight + 1 || words.scrollWidth > area.clientWidth + 1;
    if (plot.hasAttribute("tabindex")) area.toggleAttribute("data-overflow", overflow);
    onProblem(overflow ? "overflow" : overlap ? "overlap" : null);
  }
  fit();
  const Observer = area.ownerDocument.defaultView?.ResizeObserver;
  if (!Observer || !words) return () => {};
  const observer = new Observer(fit);
  observer.observe(area);
  observer.observe(words);

  return () => observer.disconnect();
}
function useFit(slide: AudienceSlide, onProblem: SlideArtProps["onProblem"]) {
  const text = useRef<HTMLSpanElement>(null);
  const figure = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (text.current && figure.current)
      return observeSlideFit(text.current, figure.current, onProblem);
    return undefined;
  }, [slide, onProblem]);
  return { text, figure };
}

function Page({ slide, title, index, count, onField, onPosition, onProblem }: SlideArtProps) {
  const copy = useCopy(slideArtCopy);
  const format = useFormatter();
  const { graphic, layout } = slide;
  const { text, figure } = useFit(slide, onProblem);
  const box = slide.position ?? initialBox(slide);
  const { corner, events, adjust } = useAdjustment(box, onPosition);
  const series = graphic.points.map(({ label, value }) => `${label} ${format.count(value)}`);
  const summary = series.length ? format.list(series, "unit") : copy.t(graphic.kind);
  return (
    <span
      className="ui-slide-page"
      data-graphic={graphic.kind}
      data-layout={layout}
      data-compact={slide.compact || undefined}
    >
      <span className="ui-slide-heading">
        <svg aria-hidden="true" viewBox="0 0 36 23">
          <path fill="currentColor" d="M0 22V12l9-5v15zM12 22V7l9-5v20zM24 22V4l9-4v22z" />
        </svg>
        <span>{title}</span>
        <span>{copy.t(graphic.kind)}</span>
      </span>
      <span className="ui-slide-text" ref={text}>
        <span>
          {(["title", "body"] as const).map((field) =>
            onField ? (
              <button
                type="button"
                key={field}
                data-field={field}
                onClick={() => onField(field)}
                aria-label={copy.t(field)}
              >
                {slide[field]}
              </button>
            ) : (
              <span key={field} data-field={field}>
                {slide[field]}
              </span>
            ),
          )}
        </span>
      </span>
      <span
        ref={figure}
        className="ui-slide-figure"
        role={onPosition ? "group" : "img"}
        aria-label={onPosition ? copy.t("graphic") + " " + summary : summary}
        style={bounds(box)}
        {...events}
      >
        <Plot graphic={graphic} wide={layout === "focus"} />
        {onPosition && <span ref={corner} className="ui-slide-corner" />}
      </span>
      <span className="ui-slide-footer">
        <span aria-hidden="true">{series.join("  /  ")}</span>
        <span>
          {String(index + 1).padStart(2, "0")} &nbsp; / &nbsp; {String(count).padStart(2, "0")}
        </span>
      </span>
      {onPosition && (
        <span className="ui-slide-adjust">
          {commands.map((command) => (
            <button
              key={command[0]}
              type="button"
              aria-label={copy.t(command[0])}
              title={copy.t(command[0])}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => adjust(command)}
            >
              {command[1]}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

/** Read-only by default. Only the editor supplies the field and position callbacks. */
export function SlideArt(props: SlideArtProps): ReactElement {
  return (
    <span className="ui-slide-art">
      <Page key={props.slide.id} {...props} />
    </span>
  );
}
