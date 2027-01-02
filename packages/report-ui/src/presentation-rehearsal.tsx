import { every, systemClock } from "@keel-kit/base";
import { type CopyNamespace, defineCopy } from "@keel-kit/copy";
import { useCopy, useLocale } from "@keel-kit/copy/react";
import { audienceSlide, type Slide, visibleSlides } from "@keel-kit/documents";
import { type ReactElement, useEffect, useLayoutEffect, useRef, useState } from "react";
import { presentationCopy } from "./presentation-copy.ts";
import { Stage } from "./presentation-parts.tsx";
import { observeSlideFit, SlideArt } from "./slide-art.tsx";

const messages = {
  pause: "Pause timer",
  start: "Start timer",
  reset: "Reset timer",
  preview: "Audience preview",
  audience: "Audience view",
  blocked: "Allow pop-ups to open the audience view.",
  unavailable: "The slide styles are unavailable in a separate window.",
  hint: "Audience view opens a separate window. Use ← and → to change slides.",
  previous: "Previous",
  next: "Next",
  finish: "Finish",
  empty: "No speaker notes.",
  upcoming: "Up next",
  advance: "Go to next slide",
  end: "End of presentation",
} as const;

export const rehearsalCopy: CopyNamespace<"rehearsal", typeof messages> = defineCopy({
  id: "rehearsal",
  baseLocale: "en",
  messages,
  translations: {
    de: {
      pause: "Timer anhalten",
      start: "Timer starten",
      reset: "Timer zurücksetzen",
      preview: "Publikumsvorschau",
      audience: "Publikumsansicht",
      blocked: "Erlaube Pop-ups, um die Publikumsansicht zu öffnen.",
      unavailable: "Das Folienlayout ist in einem separaten Fenster nicht verfügbar.",
      hint: "Die Publikumsansicht öffnet ein eigenes Fenster. Wechsle die Folien mit ← und →.",
      previous: "Zurück",
      next: "Weiter",
      finish: "Beenden",
      empty: "Keine Vortragsnotizen.",
      upcoming: "Als Nächstes",
      advance: "Zur nächsten Folie",
      end: "Ende der Präsentation",
    },
  },
});

const pad = (n: number) => String(n).padStart(2, "0");

function Timer() {
  const copy = useCopy(rehearsalCopy);
  const [started, setStarted] = useState<number | null>(() => systemClock.now());
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (started === null) return undefined;
    return every(systemClock, 1000, () => setElapsed(systemClock.now() - started));
  }, [started]);
  const toggle = () => {
    const now = systemClock.now();
    if (started === null) setStarted(now - elapsed);
    else {
      setElapsed(now - started);
      setStarted(null);
    }
  };
  const reset = () => {
    setElapsed(0);
    if (started !== null) setStarted(systemClock.now());
  };
  const seconds = Math.floor(elapsed / 1000);
  const label = copy.t(started === null ? "start" : "pause");
  return (
    <div className="ui-deck-row">
      <span className="ui-rehearsal-clock" role="timer">
        {pad(Math.floor(seconds / 60))}:{pad(seconds % 60)}
      </span>
      <button
        className="ui-deck-btn"
        type="button"
        aria-label={label}
        title={label}
        onClick={toggle}
      >
        {started === null ? "▶" : "Ⅱ"}
      </button>
      <button
        className="ui-deck-btn"
        type="button"
        aria-label={copy.t("reset")}
        title={copy.t("reset")}
        onClick={reset}
      >
        ↺
      </button>
    </div>
  );
}

// Copy just the self-contained artwork layer. Never send the host's document, scripts or theme.
function artworkStyles(sheet: CSSStyleSheet): string {
  let rules: CSSRuleList;
  try {
    rules = sheet.cssRules;
  } catch {
    // Unrelated cross-origin sheets may be opaque.
    return "";
  }
  return Array.from(rules, (rule) => {
    if (rule instanceof CSSImportRule && rule.styleSheet) return artworkStyles(rule.styleSheet);
    return rule instanceof CSSLayerBlockRule && rule.name === "ui.content.slide-art"
      ? rule.cssText
      : "";
  }).join("");
}

interface RehearsalProps {
  slides: readonly Slide[];
  index: number;
  title: string;
  onIndex: (index: number) => void;
  onExit: () => void;
}

export function Rehearsal({ slides, index, title, onIndex, onExit }: RehearsalProps): ReactElement {
  const shown = visibleSlides(slides);
  const selected = slides[index];
  const start = Math.max(
    0,
    shown.findIndex((s) => s.id === selected?.id),
  );
  if (!shown.length) return <></>;
  return (
    <VisibleRehearsal
      title={title}
      slides={shown}
      index={start}
      onIndex={(i) => {
        const next = shown[i];
        if (next) onIndex(slides.indexOf(next));
      }}
      onExit={onExit}
    />
  );
}

function VisibleRehearsal({ slides, index, title, onIndex, onExit }: RehearsalProps): ReactElement {
  const copy = useCopy(rehearsalCopy);
  const deck = useCopy(presentationCopy);
  const { locale } = useLocale();
  const dialog = useRef<HTMLDialogElement>(null);
  const preview = useRef<HTMLElement>(null);
  const [audience, setAudience] = useState<Document | null>(null);
  const [error, setError] = useState<"blocked" | "unavailable" | null>(null);
  const slide = slides[index];
  const next = slides[index + 1];
  function move(delta: number) {
    if (slides[index + delta]) onIndex(index + delta);
  }

  useLayoutEffect(() => {
    const surface = dialog.current;
    surface?.showModal();
    return () => surface?.close();
  }, []);

  useLayoutEffect(() => {
    // At either end a focused navigation control can be disabled or disappear.
    const surface = dialog.current;
    if (surface && !surface.contains(surface.ownerDocument.activeElement)) surface.focus();
  }, [index]);

  function showAudience() {
    const open = audience?.defaultView;
    if (open && !open.closed) {
      open.focus();
      return;
    }
    const styles = [...Array.from(document.styleSheets), ...document.adoptedStyleSheets]
      .map(artworkStyles)
      .join("");
    if (!styles) return setError("unavailable");
    const popup = window.open("", "_blank", "popup");
    if (!popup || popup.closed) return setError("blocked");
    popup.opener = null;
    const doc = popup.document;
    const style = doc.createElement("style");
    style.textContent = styles;
    doc.head.append(style);
    doc.body.className = "ui-deck-screen";
    setError(null);
    setAudience(doc);
  }

  useLayoutEffect(() => {
    const popup = audience?.defaultView;
    if (!audience || !popup) return undefined;
    const close = () => popup.close();
    const forget = () => setAudience(null);
    popup.addEventListener("pagehide", forget);
    window.addEventListener("pagehide", close);
    return () => {
      popup.removeEventListener("pagehide", forget);
      window.removeEventListener("pagehide", close);
      if (audience.defaultView === popup && !popup.closed) close();
    };
  }, [audience]);

  useLayoutEffect(() => {
    const popup = audience?.defaultView;
    const art = preview.current?.querySelector(":scope > .ui-slide-art");
    if (!audience || !popup || popup.closed || !art) return undefined;
    audience.documentElement.lang = locale;
    audience.title = title;
    // Import only the artwork, excluding listeners, React state and the surrounding stage controls.
    const page = audience.importNode(art, true);
    audience.body.replaceChildren(page);
    const text = page.querySelector<HTMLElement>(".ui-slide-text");
    const plot = page.querySelector<HTMLElement>(".ui-slide-figure");
    const stop = text && plot && observeSlideFit(text, plot);
    function key(event: KeyboardEvent) {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === "Escape") popup?.close();
      else if (event.key === "ArrowRight" || event.key === " ") move(1);
      else if (event.key === "ArrowLeft") move(-1);
      else return;
      event.preventDefault();
    }
    const click = (event: MouseEvent) => move(event.clientX < popup.innerWidth / 3 ? -1 : 1);
    audience.addEventListener("keydown", key);
    audience.addEventListener("click", click);
    return () => {
      stop?.();
      audience.removeEventListener("keydown", key);
      audience.removeEventListener("click", click);
    };
  });

  return (
    <dialog
      className="ui-rehearsal"
      ref={dialog}
      aria-label={deck.t("rehearse")}
      onCancel={(event) => {
        event.preventDefault();
        onExit();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault();
          move(event.key === "ArrowLeft" ? -1 : 1);
        }
      }}
    >
      <div className="ui-rehearsal-layout">
        <div className="ui-deck-row">
          <button type="button" className="ui-deck-btn" onClick={onExit}>
            ← {deck.t("back")}
          </button>
          <Timer />
        </div>
        <section ref={preview} className="ui-deck-stack">
          <div className="ui-deck-row">
            <strong>{copy.t("preview")}</strong>
            <button type="button" className="ui-deck-btn" onClick={showAudience}>
              {copy.t("audience")} ↗
            </button>
          </div>
          {error && (
            <div role="alert" className="ui-deck-warning">
              {copy.t(error)}
            </div>
          )}
          {slide && (
            <Stage slide={audienceSlide(slide)} title={title} index={index} count={slides.length} />
          )}
          <div className="ui-deck-row">
            <button
              type="button"
              className="ui-deck-btn"
              disabled={index === 0}
              onClick={() => move(-1)}
            >
              ← {copy.t("previous")}
            </button>
            <span aria-live="polite">
              {deck.t("slideOf", { n: index + 1, count: slides.length })}
            </span>
            <button
              type="button"
              className="ui-deck-btn"
              data-primary
              onClick={next ? () => move(1) : onExit}
            >
              {next ? `${copy.t("next")} →` : copy.t("finish")}
            </button>
          </div>
          <small>{copy.t("hint")}</small>
        </section>
        <aside className="ui-deck-stack">
          <div className="ui-deck-card ui-deck-stack ui-rehearsal-notes">
            <div className="ui-deck-row">
              <strong>{deck.t("notes")}</strong>
              <small>{deck.t("private")}</small>
            </div>
            <p key={slide?.id}>{slide?.notes || copy.t("empty")}</p>
          </div>
          {next ? (
            <>
              <div className="ui-deck-row">
                <strong>{copy.t("upcoming")}</strong>
                <small>{deck.t("slide", { n: index + 2 })}</small>
              </div>
              <button
                type="button"
                className="ui-deck-thumb"
                aria-label={copy.t("advance")}
                onClick={() => move(1)}
              >
                <SlideArt
                  slide={audienceSlide(next)}
                  title={title}
                  index={index + 1}
                  count={slides.length}
                />
              </button>
            </>
          ) : (
            <small>{copy.t("end")}</small>
          )}
        </aside>
      </div>
    </dialog>
  );
}
