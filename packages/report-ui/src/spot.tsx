import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type SyntheticEvent,
  useLayoutEffect,
  useRef,
} from "react";

interface SpotProps {
  children: ReactNode;
  /** Escape was pressed in here. */
  onEscape?: (() => void) | undefined;
  /** What is open in here. It comes into view with each other value. */
  current?: string | undefined;
  /** Takes the keyboard focus when it opens and nothing else has it. */
  takesFocus?: boolean;
  /** Among others of its kind, this comment is the one that is open. */
  marked?: boolean;
}
/** The line under commented words, around the comment. */
const MARKED = {
  borderRadius: "var(--ui-radius-card)",
  boxShadow: "0 0 0 1px var(--ui-status-warning-fill)",
} as const;
/** What a list entry needs and no primitive has. The keyboard focus stays in here when the button that had it goes
 * away, and Escape closes what is open. */
export function Spot({
  children,
  onEscape,
  current,
  takesFocus = false,
  marked = false,
}: SpotProps): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const inside = useRef(false);
  useLayoutEffect(() => {
    if (takesFocus) inside.current = true;
    if (current) ref.current?.scrollIntoView({ block: "nearest" });
  }, [current, takesFocus]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !inside.current) return;
    const { activeElement } = el.ownerDocument;
    // A press in Safari gives the focus to what is around the button.
    if (activeElement && !activeElement.contains(el)) return;
    el.querySelector<HTMLElement>("textarea, button:not(:disabled)")?.focus({
      preventScroll: true,
    });
  });
  return (
    <div
      ref={ref}
      role="presentation"
      style={marked ? MARKED : undefined}
      onFocus={() => {
        inside.current = true;
      }}
      onBlur={(e) => {
        inside.current = e.currentTarget.contains(e.relatedTarget);
      }}
      onKeyDown={(e) => {
        // React also passes on keys from a menu that was opened in here.
        if (e.key !== "Escape" || !onEscape) return;
        if (!(e.target instanceof Node && e.currentTarget.contains(e.target))) return;
        e.stopPropagation();
        onEscape();
      }}
    >
      {children}
    </div>
  );
}
const WORDS = {
  flex: 1,
  minWidth: 0,
  marginInline: "calc(-1 * var(--ui-space-2))",
  textAlign: "start",
} as const;
/** The words of a line that can be pressed. They take its whole width and start where other text does, so the space
 * that a press has around itself stands outside. */
export function Words({ children }: { children: ReactNode }): ReactElement {
  return <div style={WORDS}>{children}</div>;
}
/** A report has space around its text. In a dialog or a card that space stands outside, so the words start where the
 * others there do. */
const FLUSH = { marginInline: "calc(-1 * var(--ui-space-3))" } as const;
export function Flush({ children }: { children: ReactNode }): ReactElement {
  return <div style={FLUSH}>{children}</div>;
}
/** A card beside the text is wide enough for its buttons, whatever it says, and for the four at its top beside the
 * words there. It is as high as the popover may be. */
const CARD = {
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-2)",
  minInlineSize: "min(max(18rem, 4 * max(var(--ui-hit), var(--ui-size-control-sm)) + 9rem), 80vw)",
  maxBlockSize: "calc(var(--ui-popover-room, 100vh) - 2 * var(--ui-space-4) - 2px)",
} as const;
/** What scrolls between the top and the buttons. It reaches to the edge of the card and leaves room for the line
 * around a focused button. */
const BETWEEN = {
  minBlockSize: 0,
  overflow: "auto",
  overscrollBehavior: "contain",
  marginInline: "calc(-1 * var(--ui-space-4))",
  paddingInline: "var(--ui-space-4)",
  marginBlock: "calc(-1 * var(--ui-space-1))",
  paddingBlock: "var(--ui-space-1)",
} as const;
export function Wide({
  head,
  children,
  actions,
}: {
  head: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
}): ReactElement {
  return (
    <div style={CARD}>
      <div style={{ flexShrink: 0 }}>{head}</div>
      <div style={BETWEEN} data-part="body">
        {children}
      </div>
      {actions && <div style={{ flexShrink: 0 }}>{actions}</div>}
    </div>
  );
}
/** A button of a card shows only its icon, and the icon ends at the edge where the buttons below do. */
const EDGE = {
  marginInlineEnd: "calc((var(--ui-space-4) - max(var(--ui-hit), var(--ui-size-control-sm))) / 2)",
} as const;
export function ToEdge({ children }: { children: ReactNode }): ReactElement {
  return <div style={EDGE}>{children}</div>;
}
/** The title of a card is as large as a row of a list, not as a heading of a page. */
const SMALL: CSSProperties & Record<`--${string}`, string> = {
  "--ui-text-headline-size": "var(--ui-list-size)",
  "--ui-text-headline-line": "var(--ui-list-line)",
};
export function SmallTitle({ children }: { children: ReactNode }): ReactElement {
  return <div style={SMALL}>{children}</div>;
}
/** A question that takes the place of something else. It gets the keyboard when it appears, so that it is read out. */
export function Question({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const take = () => ref.current?.focus({ preventScroll: true });
    // The dialog that asked for it can still be closing. Until then nothing behind it takes the focus.
    const behind = ref.current?.closest("[inert]");
    if (!behind) {
      take();
      ref.current?.scrollIntoView({ block: "nearest" });
      return undefined;
    }
    const opened = new MutationObserver(() => {
      opened.disconnect();
      take();
    });
    opened.observe(behind, { attributeFilter: ["inert"] });
    return () => opened.disconnect();
  }, []);
  return (
    <div ref={ref} role="group" aria-label={label} tabIndex={-1}>
      {children}
    </div>
  );
}
/** A field that opens with words in it has the caret behind them. */
export function Written({ children }: { children: ReactNode }): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const field = ref.current?.querySelector("textarea");
    field?.setSelectionRange(field.value.length, field.value.length);
  }, []);
  return <div ref={ref}>{children}</div>;
}
/** Keys that would change a text: a character, or what deletes and breaks lines. A space scrolls the page. */
const writes = ({ key, ctrlKey, metaKey, altKey }: KeyboardEvent) =>
  !ctrlKey && !metaKey && !altKey && key !== " "
    ? /^.$/u.test(key) || ["Backspace", "Delete", "Enter"].includes(key)
    : false;
interface ScriptProps {
  children: ReactNode;
  /** The keyboard came into the words (true) or left them. The buttons around the words do not count. */
  onWords: (inside: boolean) => void;
  /** Somebody typed or pasted into words that cannot be changed. */
  onRefused?: (() => void) | undefined;
}
const inWords = ({ target }: SyntheticEvent) =>
  target instanceof Element && !target.closest("button, [role=toolbar], [role=menu]");
/** Tells what the keyboard does in the text of a report. */
export function Script({ children, onWords, onRefused }: ScriptProps): ReactElement {
  return (
    <div
      role="presentation"
      onFocus={(e) => onWords(inWords(e))}
      onBlur={() => onWords(false)}
      onKeyDown={(e) => {
        if (onRefused && inWords(e) && writes(e)) onRefused();
      }}
      onPaste={(e) => {
        if (onRefused && inWords(e)) onRefused();
      }}
    >
      {children}
    </div>
  );
}
