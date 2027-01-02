import { jsonEqual } from "@keel-kit/base";
import { type Label, msg } from "@keel-kit/copy";
import { useCopy, useLabel } from "@keel-kit/copy/react";
import {
  audienceSlide,
  type DocumentState,
  makePresentation,
  type Presentation,
  presentationOf,
  type ReportView,
  type Slide,
  type SlideSource,
  savedRevisions,
  slideFieldId,
  visibleSlides,
} from "@keel-kit/documents";
import { type ReactElement, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { otherSide } from "./change-list.ts";
import { useReport } from "./changes.tsx";
import { word } from "./copy.ts";
import type { DocumentPlace } from "./index.ts";
import { presentationCopy } from "./presentation-copy.ts";
import {
  SlideEditor,
  SlideOutline,
  SlideReview,
  type SlideReviewProps,
} from "./presentation-parts.tsx";
import { Rehearsal } from "./presentation-rehearsal.tsx";
import { resolveView } from "./projection.ts";
import { SlideArt } from "./slide-art.tsx";

export interface PresentationProps extends DocumentPlace {
  onSelection?(this: void, documentId: string, slideId: string): void;
  onSourceReport?(this: void, source: SlideSource): void;
  renderSource?(this: void, source: SlideSource): ReactNode;
  suggest?: SlideReviewProps["suggest"];
}

type Mode = NonNullable<ReportView["slideView"]>;
function belongs(slide: Slide, id: string | undefined) {
  return (
    id === slideFieldId(slide.id, "title") ||
    id === slideFieldId(slide.id, "body") ||
    id === slideFieldId(slide.id, "notes")
  );
}

function SlideHistory({
  state,
  slide,
  index,
  count,
  restore,
}: {
  state: DocumentState;
  slide: Slide;
  index: number;
  count: number;
  restore: (slide: Slide) => void;
}) {
  const copy = useCopy(presentationCopy);
  const versions = [
    ...state.history.toReversed().map((entry) => entry.before),
    ...savedRevisions(state)
      .toReversed()
      .map((entry) => entry.report),
  ];
  const earlier: Slide[] = [];
  for (const report of versions) {
    const found = presentationOf(report)?.slides.find((s) => s.id === slide.id);
    if (!found) continue;
    const previous = { ...found, notes: slide.notes };
    if (!jsonEqual(previous, slide) && !earlier.some((item) => jsonEqual(previous, item)))
      earlier.push(previous);
  }
  return (
    <div className="ui-deck-card ui-deck-stack">
      <strong>{copy.t("previous")}</strong>
      <span>{copy.t(earlier.length ? "historyHint" : "empty")}</span>
      <div className="ui-deck-versions">
        {earlier.map((item, i) => (
          <div key={i} className="ui-deck-stack">
            <SlideArt title={state.title} index={index} count={count} slide={audienceSlide(item)} />
            <button type="button" className="ui-deck-btn" onClick={() => restore(item)}>
              {copy.t("restore")}
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

function Deck({
  place,
  state,
  deck,
  saved,
}: {
  place: PresentationProps;
  state: DocumentState;
  deck: Presentation;
  saved: boolean;
}) {
  const {
    report,
    view,
    onView,
    ids,
    Menu,
    ChangeCard,
    onSelection,
    onSourceReport,
    renderSource,
    suggest,
  } = place;
  const copy = useCopy(presentationCopy);
  const { text } = useLabel();
  const now = useReport(report);
  const [history, showHistory] = useState(false);
  const [rehearsing, rehearse] = useState(false);
  const [message, tell] = useState<Label>();
  const box = useRef<HTMLDivElement>(null);
  const { source, slides } = deck;
  const visible = visibleSlides(slides);
  const count = slides.length;
  const index = Math.max(
    0,
    slides.findIndex((s) => s.id === view.slideId),
  );
  const slide = slides[index];
  const preview = view.pane === "preview";
  const readOnly = !!place.readOnly || saved || preview;
  const focused = now.focus?.kind === "change" ? now.focus.id : undefined;
  const relevant =
    !saved && slide
      ? now.changes.filter((ch) => ch.edits.some((e) => belongs(slide, e.range?.id)))
      : [];
  const change =
    relevant.find((ch) => ch.id === focused) ?? relevant.find((ch) => ch.status !== "rejected");
  const pending = change?.status === "open" ? change : undefined;
  const review = !readOnly && suggest;
  const home = source ? "outline" : "slides";
  const active = source ? "edit" : "slides";
  const mode = view.slideView === "review" && !review ? active : (view.slideView ?? home);
  const viewing = mode === "slides";
  const openSlide = viewing ? "slides" : "edit";
  const wasReviewing = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (view.slideView === "review" && wasReviewing.current && !pending) go(active);
    wasReviewing.current = view.slideView === "review" ? pending?.id : undefined;
  }, [view.slideView, pending?.id]);
  function go(slideView: Mode, id = slide?.id) {
    if (!id) return;
    showHistory(false);
    onView({ ...view, slideView, slideId: id, mode: "editing" });
  }
  useLayoutEffect(() => {
    if (!saved && !preview && slide) onSelection?.(state.id, slide.id);
  }, [state.id, slide?.id, onSelection, saved, preview]);
  useLayoutEffect(() => {
    const target = now.target?.[0];
    if (!target || saved || preview || rehearsing) return;
    const hit = slides.find((s) => belongs(s, target.id));
    if (hit) go(openSlide, hit.id);
    report.arrived();
    box.current?.scrollIntoView({ block: "nearest" });
  }, [now.target, saved, preview, rehearsing]);
  useLayoutEffect(() => {
    box.current
      ?.querySelector('[aria-current="true"]')
      ?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [slide?.id, mode]);
  if (!slide) return <></>;
  const n = index + 1;
  const title = state.title;
  const art = (item: Slide, i: number, all: Slide[]) => (
    <SlideArt
      key={item.id}
      slide={audienceSlide(item)}
      title={title}
      index={i}
      count={all.length}
    />
  );
  if (preview) return <div className="ui-deck ui-deck-stack">{visible.map(art)}</div>;
  const commit = (items: Slide[]) => {
    if (readOnly || !visibleSlides(items).length || jsonEqual(items, slides)) return;
    tell(undefined);
    void report.draft.command({
      kind: "edit",
      report: makePresentation({ ...deck, slides: items }),
    });
  };
  const edit = (item: Slide) => commit(slides.map((s) => (s.id === item.id ? item : s)));
  const lastVisible = (item: Slide) => !item.hidden && visible.length === 1;
  function toggle(item: Slide) {
    const { hidden, ...shown } = item;
    edit(hidden ? shown : { ...shown, hidden: true });
  }
  const move = (i: number, to: number) => {
    const item = slides[i];
    if (!item || !slides[to]) return;
    const next = slides.toSpliced(i, 1);
    next.splice(to, 0, item);
    commit(next);
    go(mode, item.id);
  };
  const add = (i: number, from?: Slide) => {
    const item: Slide = from
      ? { ...from, id: ids.next() }
      : {
          id: ids.next(),
          title: copy.t("newTitle"),
          body: "",
          notes: "",
          compact: false,
          layout: "split",
          graphic: { kind: "question", points: [] },
        };
    commit(slides.toSpliced(i, 0, item));
    go("edit", item.id);
  };
  const remove = (i: number) => {
    if (count <= 1) return;
    const next = slides.toSpliced(i, 1);
    commit(next);
    go(mode, slides[i]?.id === slide.id ? (next[i] ?? next[i - 1])?.id : slide.id);
  };
  const controls = readOnly || viewing ? {} : { onEdit: edit };
  const step = (redo: boolean, id?: string) => {
    if (readOnly) return;
    void (redo ? report.redo(id) : report.undo(id)).then((answer) =>
      tell(answer.ok ? answer.said : answer.reason),
    );
  };
  const undo = !readOnly && (
    <span className="ui-deck-row ui-deck-end">
      <button
        className="ui-deck-btn"
        type="button"
        disabled={!now.canUndo}
        aria-label={copy.t("undo")}
        title={copy.t("undo")}
        onClick={() => step(false)}
      >
        ↶
      </button>
      <button
        className="ui-deck-btn"
        type="button"
        disabled={!now.canRedo}
        aria-label={copy.t("redo")}
        title={copy.t("redo")}
        onClick={() => step(true)}
      >
        ↷
      </button>
    </span>
  );
  const tab = (v: Mode) => (
    <button type="button" aria-pressed={mode === v} onClick={() => go(v)}>
      {copy.t(v)}
    </button>
  );
  const props = { title, slide, index, count, ...controls };
  const decision = change && (
    <ChangeCard
      id={change.id}
      report={report}
      readOnly={readOnly}
      {...(place.onSource && { onSource: place.onSource })}
    />
  );
  const projected = mode === "review" && pending ? otherSide(state, pending) : undefined;
  const proposed = projected && presentationOf(projected)?.slides.find((s) => s.id === slide.id);

  return (
    <div
      className="ui-deck ui-deck-stack"
      ref={box}
      onKeyDown={(e) => {
        if (
          readOnly ||
          !(e.metaKey || e.ctrlKey) ||
          e.key.toLowerCase() !== "z" ||
          e.target instanceof HTMLTextAreaElement
        )
          return;
        e.preventDefault();
        step(e.shiftKey);
      }}
    >
      <div className="ui-deck-row ui-deck-header">
        <div className="ui-deck-tabs">
          {!source && tab("slides")}
          {tab("outline")}
          {tab("edit")}
          {review && tab("review")}
          <button
            type="button"
            onClick={() => {
              go(openSlide);
              rehearse(true);
            }}
          >
            ▷ {copy.t("rehearse")}
          </button>
        </div>
        {source && onSourceReport && (
          <button type="button" className="ui-deck-btn" onClick={() => onSourceReport(source)}>
            {copy.t("report")} ↗
          </button>
        )}
      </div>
      {message && <div role="status">{text(message)}</div>}
      {change && !(mode === "review" && pending) && (
        <div className="ui-deck-card">
          {change.status === "open" || focused === change.id ? (
            decision
          ) : (
            <div className="ui-deck-row">
              {text(change.title)}
              {!readOnly && !change.blocked && (
                <button
                  className="ui-deck-btn ui-deck-end"
                  type="button"
                  onClick={() => step(change.status === "undone", change.id)}
                >
                  {text(word(change.status === "undone" ? "sheetRedo" : "sheetUndo"))}
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {mode === "outline" ? (
        <>
          <div className="ui-deck-row">
            <h2>{copy.t("outlineTitle")}</h2>
            {undo}
          </div>
          {!readOnly && <span>{copy.t("hint")}</span>}
          <div className="ui-deck-outline">
            <div className="ui-deck-stack">
              <SlideOutline
                title={title}
                slides={slides}
                onOpen={(i) => go("edit", slides[i]?.id)}
                {...controls}
                {...(!readOnly && { onMove: move })}
              />
              <div className="ui-deck-row">
                {!readOnly && (
                  <button type="button" className="ui-deck-btn" onClick={() => add(count)}>
                    + {copy.t("add")}
                  </button>
                )}
                <button
                  type="button"
                  data-primary
                  className="ui-deck-btn ui-deck-end"
                  onClick={() => go("edit")}
                >
                  {copy.t("editSlides")} →
                </button>
              </div>
            </div>
            {source && (
              <div className="ui-deck-card ui-deck-stack ui-deck-source">
                <span>{copy.t("source")}</span>
                {renderSource?.(source)}
                {onSourceReport && (
                  <button
                    className="ui-deck-btn"
                    type="button"
                    onClick={() => onSourceReport(source)}
                  >
                    {copy.t("open")} ↗
                  </button>
                )}
              </div>
            )}
          </div>
        </>
      ) : mode === "review" && review ? (
        pending && !proposed ? (
          <div className="ui-deck-card">{decision}</div>
        ) : (
          <SlideReview
            key={pending?.id ?? slide.id}
            {...props}
            suggest={review}
            {...(proposed && { pending: { slide: audienceSlide(proposed), decision } })}
            onClose={() => go(active)}
          />
        )
      ) : (
        <>
          <div className="ui-deck-work">
            <div className="ui-deck-rail">
              {slides.map((item, i) => (
                <Menu
                  key={item.id}
                  surface="selection"
                  layout="block"
                  more="none"
                  label={msg(presentationCopy, "slide", { n: i + 1 })}
                  items={[
                    {
                      id: "open",
                      label: msg(presentationCopy, viewing ? "slide" : "openSlide", { n: i + 1 }),
                      run: () => go(openSlide, item.id),
                    },
                    ...(!readOnly && !viewing
                      ? [
                          {
                            id: "visibility",
                            label: msg(presentationCopy, item.hidden ? "unhide" : "hide"),
                            disabled: lastVisible(item),
                            run: () => toggle(item),
                          },
                          {
                            id: "duplicate",
                            label: msg(presentationCopy, "duplicate"),
                            run: () => add(i + 1, item),
                          },
                          {
                            id: "up",
                            label: msg(presentationCopy, "up", { n: i + 1 }),
                            disabled: i === 0,
                            run: () => move(i, i - 1),
                          },
                          {
                            id: "down",
                            label: msg(presentationCopy, "down", { n: i + 1 }),
                            disabled: i === count - 1,
                            run: () => move(i, i + 1),
                          },
                          {
                            id: "remove",
                            label: msg(presentationCopy, "remove"),
                            danger: true,
                            disabled: lastVisible(item),
                            run: () => remove(i),
                          },
                        ]
                      : []),
                  ]}
                >
                  <button
                    type="button"
                    className="ui-deck-thumb"
                    aria-current={index === i}
                    aria-label={copy.t("slide", { n: i + 1 })}
                    onClick={() => go(openSlide, item.id)}
                  >
                    {art(item, i, slides)}
                    {item.hidden && <span>{copy.t("hidden")}</span>}
                  </button>
                </Menu>
              ))}
              {!readOnly && !viewing && (
                <button
                  className="ui-deck-btn"
                  type="button"
                  aria-label={copy.t("add")}
                  title={copy.t("add")}
                  onClick={() => add(n)}
                >
                  +
                </button>
              )}
            </div>
            <SlideEditor
              {...props}
              toolbar={
                <>
                  <div className="ui-deck-row">
                    <strong>{copy.t("slideOf", { n, count })}</strong>
                    {undo}
                    {!readOnly && !viewing && (
                      <button
                        className="ui-deck-btn"
                        type="button"
                        aria-expanded={history}
                        onClick={() => showHistory(!history)}
                      >
                        {copy.t("history")}
                      </button>
                    )}
                  </div>
                  {history && (
                    <SlideHistory
                      state={state}
                      slide={slide}
                      count={count}
                      index={index}
                      restore={(item) => {
                        edit(item);
                        showHistory(false);
                      }}
                    />
                  )}
                </>
              }
              actions={
                <span className="ui-deck-row ui-deck-end">
                  <button
                    type="button"
                    className="ui-deck-btn"
                    disabled={lastVisible(slide)}
                    onClick={() => toggle(slide)}
                  >
                    {copy.t(slide.hidden ? "unhide" : "hide")}
                  </button>
                  <button
                    className="ui-deck-btn"
                    type="button"
                    aria-label={copy.t("duplicate")}
                    title={copy.t("duplicate")}
                    onClick={() => add(n, slide)}
                  >
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 20 20"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                    >
                      <path d="M4 13H2V2h11v2M7 7h11v11H7z" />
                    </svg>
                  </button>
                  <button
                    className="ui-deck-btn"
                    type="button"
                    disabled={lastVisible(slide)}
                    aria-label={copy.t("remove")}
                    title={copy.t("remove")}
                    onClick={() => remove(index)}
                  >
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 20 20"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                    >
                      <path d="M2 5h16M7 5V2h6v3M5 5l1 13h8l1-13" />
                    </svg>
                  </button>
                </span>
              }
            >
              {review && (
                <>
                  <button
                    className="ui-deck-btn"
                    type="button"
                    data-primary
                    onClick={() => go("review")}
                  >
                    {copy.t("suggest")}
                  </button>
                  <span>{copy.t("scope", { n })}</span>
                </>
              )}
            </SlideEditor>
          </div>
        </>
      )}
      {rehearsing && (
        <Rehearsal
          title={title}
          slides={slides}
          index={index}
          onIndex={(i) => go(openSlide, slides[i]?.id)}
          onExit={() => rehearse(false)}
        />
      )}
    </div>
  );
}

export function PresentationDocument(place: PresentationProps): ReactElement {
  const { state, rejectedInput } = useReport(place.report);
  const version = state && resolveView(state, place.view);
  const deck = version && presentationOf((!version.saved && rejectedInput) || version.report);
  if (!state || !version || !deck) return <></>;
  return (
    <Deck
      key={JSON.stringify([state.id, version.saved?.id])}
      place={place}
      state={state}
      deck={deck}
      saved={!!version.saved}
    />
  );
}
