// The space of one page: the page itself, a column beside it and the notices at its bottom edge.

import {
  type Context,
  createContext,
  type JSX,
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { settleNotices, showOneNotice } from "./notices.ts";

/** The width of a column beside the page and what the page keeps of its own, in px. */
const COLUMN = 320,
  CONTENT = 420,
  /** Below this height a notice takes as little as it can. */
  LOW = 480;

interface Frame {
  /** Where a list beside the content is drawn: a column, or a sheet over the end of a narrow page. */
  side: HTMLElement | null;
  /** Whether there is room for the column. */
  wide: boolean;
  notices: HTMLElement | null;
}
/** The space of the page something is drawn in. Null outside a page and in a layer that covers it. */
export const PageSpace: Context<Frame | null> = createContext<Frame | null>(null);
export function PageFrame(p: { paper: boolean | undefined; children: ReactNode }): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const [side, setSide] = useState<HTMLElement | null>(null),
    [notices, setNotices] = useState<HTMLElement | null>(null),
    [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const frame = ref.current;
    if (!frame || !notices) return undefined;
    frame.style.setProperty("--ui-page-column", COLUMN + "px");
    const low = () => frame.clientHeight < LOW;
    const read = () => {
      frame.dataset["low"] = String(low());
      settleNotices();
      setWide(frame.clientWidth >= COLUMN + CONTENT);
      // The end of the page can be scrolled out from under the notices.
      frame.style.setProperty("--ui-page-notices", notices.offsetHeight + "px");
    };
    const stop = showOneNotice(notices, low);
    read();
    const resize = new ResizeObserver(read);
    resize.observe(frame);
    resize.observe(notices);
    return () => {
      resize.disconnect();
      stop();
    };
  }, [notices]);
  const frame = useMemo(() => ({ side, notices, wide }), [side, notices, wide]);
  return (
    <PageSpace value={frame}>
      <div ref={ref} className="ui-page-frame" data-paper={p.paper} data-wide={wide}>
        {p.children}
        <div ref={setNotices} className="ui-page-notices" />
        <div ref={setSide} className="ui-page-side" />
      </div>
    </PageSpace>
  );
}
