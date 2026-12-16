import { CHART_MARKS, type Hex, parsePaletteSeed, toHex } from "@keel-kit/tokens";
import { type JSX, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useUi } from "./provider.tsx";

const paths = {
  pencil: "M15 5l4 4M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z",
  undo: "M9 5L3 11l6 6M4 11h10q7 0 7 8",
  redo: "M15 5l6 6-6 6M20 11H10q-7 0-7 8",
  history: "M3 4v6h6M3 10a9 9 0 1 1 1 7M12 7v5l3 2",
  save: "M4 3h12l5 5v13H3V3h1M8 3v6h8V3M7 21v-7h10v7",
  download: "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
  next: "M9 5l7 7-7 7",
  down: "M6 9l6 6 6-6",
  check: "M4 12l5 5L20 6",
  replay: "M3 4v6h6M3 10a9 9 0 1 1 1 7",
  x: "M5 5l14 14M19 5L5 19",
  arrow: "M3 12h17m-7-7 7 7-7 7",
  compare: "M9 4H3v16h6M15 4h6v16h-6M12 2v20",
  phone: "M7 2h10q2 0 2 2v16q0 2-2 2H7q-2 0-2-2V4q0-2 2-2M11 18h2",
  desktop: "M4 4h16q2 0 2 2v9q0 2-2 2H4q-2 0-2-2V6q0-2 2-2m8 13v4m-5 0h10",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.5 1.5m13 13L20 20M4 20l1.5-1.5m13-13L20 4",
  moon: "M20 15a9.5 9.5 0 0 1-11-12A9.5 9.5 0 1 0 20 15Z",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5m0-9v.25",
  expand: "M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6",
  bookmark: "M5 4q0-1 1-1h12q1 0 1 1v17l-7-5-7 5z",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6v6l4 2",
  compass: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M16 8l-2.5 5.5L8 16l2.5-5.5z",
  waves: "M2 7q2 2 5 0t5 0 5 0 5 0M2 12q2 2 5 0t5 0 5 0 5 0M2 17q2 2 5 0t5 0 5 0 5 0",
  presets: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  colour:
    "M12 3a9 9 0 0 0 0 18q3 0 2-3t3-3q4 0 4-4a9 9 0 0 0-9-8M7 11h.3M10 7.5h.3M15 8.5h.3M17 12h.3",
  shape: "M4 20V10q0-6 6-6h10M4 14v6h6m4 0h1m4 0h1m0-5v-1m0-5V8",
  type: "M2 19L8 5l6 14M4 15h8m4-4q6-3 6 2v6m0-5q-7 0-6 4t6-1",
  layout: "M3 4h18v16H3zM3 10h18M10 10v10",
  surface: "M2 8l10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5",
  pace: "M1 9h6m-5 6h5M9 4h4m-4 16h4M22 12a6 6 0 1 1-12 0 6 6 0 1 1 12 0",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3M12 15v2",
  unlock: "M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0M12 15v2",
  wand: "M3 18L15 6l3 3L6 21zM12 9l3 3M5 3v5M2.5 5.5h5M18 15v5m-2.5-2.5h5M19 2v3m-1.5-1.5h3",
};
export type SymbolName = keyof typeof paths;
export function SymbolIcon({ name }: { name: SymbolName }): JSX.Element {
  return (
    <svg
      className="ui-symbol"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
/** A tonal illustration to reveal the effect of overlays on busy content. */
export function Coast({ hue }: { hue: number }): JSX.Element {
  const tone = (l: number, c: number) => toHex({ h: hue, l, c });
  const paint = {
    sky: tone(0.9, 0.05),
    sun: "#fff9e9",
    shine: "#ffffff",
    haze: tone(0.74, 0.08),
    mid: tone(0.59, 0.12),
    deep: tone(0.4, 0.1),
    water: tone(0.67, 0.1),
    inkSea: tone(0.26, 0.06),
  };
  return (
    <svg
      className="ui-coast"
      viewBox="0 0 360 202"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      preserveAspectRatio="xMidYMid slice"
    >
      <path fill={paint.sky} d="M0 0H360V202H0z" />
      <circle cx="266" cy="61" r="31" fill={paint.sun} />
      <path
        fill={paint.shine}
        opacity=".42"
        d="M40 43q12-4 23-3Q79 21 93 38q12-3 19 4l23 1zM181 66q10-2 17-2 11-11 19 0l17 2zM286 36q20-5 24-2 16-16 29-1l21 3z"
      />
      <path
        fill={paint.haze}
        d="M0 44l55 20 24 18 27-9 10 1 36 19 55-16 10 1 32 17 20-5 19 2 72-31v62H0Z"
      />
      <path
        fill={paint.mid}
        d="M0 52l45 2 19 15 38 19 17 4 22 17-141 9zM360 57l-28 4-25 16-35 3-32 19-25 9h145z"
      />
      <path
        fill={paint.deep}
        d="M0 36l18 11 3 12 23 14 8 20 25 6 22 14H0ZM360 70l-27 21-48 12-10 10h85z"
      />
      <path fill={paint.inkSea} d="m0 72 22 19 14 3 9 10 29 8H0Z" />
      <g fill={paint.shine}>
        <path d="M74 94v-6l6-4 6 4v7ZM88 97v-7l5-3 6 4v9ZM68 93v-5l-4-3-4 3v4Z" />
        <path d="M315 93l3-24h5l2 21zM317 64h7v4h-7z" />
      </g>
      <path fill={paint.inkSea} d="M315 69h11v2h-11zm0-5 5.5-5 5.5 5zM320 75h1.7v3H320z" />
      <path fill={paint.water} d="M0 109H360V202H0Z" />
      <path
        fill={paint.mid}
        opacity=".7"
        d="M0 112q61 13 113 10l-38 4 113 9-188 6zM360 109l-48 7-68 1 42-7z"
      />
      <path
        fill={paint.deep}
        d="M0 107l104 5-28 3H0zm360-16-26 4-21 10-19 6h66zM0 137q57-13 111 2t152-2q52-14 97-9v74H0Z"
      />
      <path
        fill={paint.inkSea}
        d="M0 159q49-26 97-11t115 12q-86 7-129-4t-83 8zm360-20q-36-5-81 17t-119 22q-88-2-160-12v36h360z"
      />
      <g stroke={paint.shine} strokeLinecap="round" opacity=".8">
        <path d="M253 113h31m-40 4h27m-9 4h28m-42 2h20m-24 5h36m-21 4h10M56 120h33m-6 10h18m12-13h11m77-3h21M21 135h26m34 6h18M309 125h15M229 147h9M35 158h22m226-4h30m-25 19h36m-284 4h16" />
        <path strokeWidth="2" d="M260 115h10m-13 10h13m-9 10h19m-38 4h17m-130 1h45" />
      </g>
      <g stroke={paint.inkSea} strokeWidth="1.6" strokeLinecap="round">
        <path d="M118 33q7-1 10 4 2-6 8-7m5-9q5 0 7 3 1-4 5-4m-52 27q4-1 6 3 2-3 6-4M175 49v77" />
      </g>
      <path d="M171 54Q165 88 126 116l45-3Z" fill="#fffdf3" />
      <path d="M179 62q25 29 30 55l-30-4z" fill="#fff1cd" />
      <path d="M126 124h92l-17 10h-56q-12-2-19-10Z" fill={paint.inkSea} />
      <path d="M132 123h82l-5 3h-73Z" fill="#fff8d7" />
      <path d="m176 50 18 4-18 4Z" fill="#e26738" />
      <path
        d="M128 136h82m-70 4h27m15 2h13m6-4h13"
        stroke="#fff9dc"
        opacity=".75"
        strokeLinecap="round"
      />
    </svg>
  );
}
export function Tool({
  icon,
  title,
  children,
  onPress,
  selected,
  disabled,
  primary = false,
}: {
  icon?: SymbolName;
  title: string;
  children?: ReactNode;
  onPress: () => void;
  selected?: boolean;
  disabled?: boolean;
  primary?: boolean;
}): JSX.Element {
  return (
    <button
      type="button"
      className="ui-tool"
      title={title}
      aria-label={title}
      disabled={disabled}
      data-primary={primary}
      data-symbol={icon !== undefined}
      aria-pressed={selected}
      data-pressed={selected}
      onClick={onPress}
    >
      {icon && <SymbolIcon name={icon} />}
      {icon ? <span className="ui-tool-label">{children}</span> : (children ?? title)}
    </button>
  );
}
export function Tools({ name, children }: { name: string; children: ReactNode }): JSX.Element {
  return (
    <div className="ui-tools" role="group" aria-label={name}>
      {children}
    </div>
  );
}
export function RailSection({
  icon,
  title,
  summary,
  active,
  open,
  lock,
  locked,
  children,
}: {
  icon: SymbolName;
  title: string;
  summary?: string;
  active: boolean;
  open: () => void;
  lock?: () => void;
  locked?: boolean;
  children: ReactNode;
}): JSX.Element {
  return (
    <section className="ui-rail-section">
      <div className="ui-tool-row">
        <button
          type="button"
          className="ui-tool ui-tool-wide"
          aria-expanded={active}
          data-expanded={active}
          onClick={open}
        >
          <SymbolIcon name={icon} />
          <span className="ui-tool-name">
            {title}
            {summary && <span className="ui-tool-summary">{summary}</span>}
          </span>
          <SymbolIcon name={active ? "down" : "next"} />
        </button>
        {lock && (
          <Tool
            icon={locked ? "lock" : "unlock"}
            title={(locked ? "Unlock " : "Lock ") + title}
            selected={locked ?? false}
            onPress={lock}
          />
        )}
      </div>
      {active && <div className="ui-rail-panel">{children}</div>}
    </section>
  );
}
export function PaletteCards({
  items,
}: {
  items: readonly { label: string; hue: number; selected: boolean; pick: () => void }[];
}): JSX.Element {
  return (
    <div className="ui-palette-list">
      {items.map((p) => (
        <button
          type="button"
          className="ui-palette"
          key={p.label}
          aria-pressed={p.selected}
          data-pressed={p.selected}
          onClick={p.pick}
        >
          <Coast hue={p.hue} />
          {p.label}
        </button>
      ))}
    </div>
  );
}
export function SeedInput({
  value,
  change,
}: {
  value: Hex;
  change: (v: string) => void;
}): JSX.Element {
  const [draft, set] = useState<string>(value);
  useLayoutEffect(() => set(value), [value]);
  return (
    <label className="ui-tool-row">
      Seed
      <input
        className="ui-seed"
        type="color"
        aria-label="Pick colour"
        value={value}
        onChange={(e) => change(e.target.value)}
      />
      <input
        className="ui-name"
        aria-label="Hex colour"
        value={draft}
        pattern="#?([a-fA-F0-9]{3}|[a-fA-F0-9]{6})"
        onChange={(e) => {
          set(e.target.value);
          const next = parsePaletteSeed(e.target.value);
          if (next && e.target.value.length >= 6) change(next);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        onBlur={() => {
          const next = parsePaletteSeed(draft);
          if (next && next !== value) change(next);
          set(next ?? value);
        }}
      />
    </label>
  );
}
export function Scale({
  label,
  value,
  min,
  max,
  step,
  suffix = "",
  change,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  change: (v: number) => void;
}): JSX.Element {
  return (
    <label className="ui-tool-row">
      {label}
      <input
        className="ui-slider"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => change(e.target.valueAsNumber)}
      />
      {value}
      {suffix}
    </label>
  );
}
export function ImportFile({ load }: { load: (raw: string) => void }): JSX.Element {
  return (
    <label className="ui-import">
      Open Studio project
      <input
        type="file"
        accept=".json"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) {
            if (f.size > 1000000) load("");
            else void f.text().then(load, () => load(""));
          }
        }}
      />
    </label>
  );
}
type ResponsiveSlot =
  | ReactNode
  | ((size: { small: boolean; duo: boolean; narrow: boolean }) => ReactNode);
export function Workbench(p: {
  onUndo?: () => void;
  onRedo?: () => void;
  onEscape?: () => void;
  mobileRail?: ReactNode;
  expandPreview?: { label: string; open: () => void };
  comparison?: ResponsiveSlot;
  title: string;
  name: string;
  rename: (s: string) => void;
  actions: ReactNode;
  rail: ReactNode;
  toolbar: ResponsiveSlot;
  footer: ResponsiveSlot;
  focus: boolean;
  children: ResponsiveSlot;
}): JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const [width, resize] = useState(() => innerWidth);
  const small = width < 820;
  const board = useRef<HTMLDivElement>(null);
  const footer = useRef<HTMLDivElement>(null);
  const fitted = small && !!p.expandPreview;
  const miniature = fitted && !p.focus;
  const slot = (v: ResponsiveSlot) =>
    typeof v === "function" ? v({ small, duo: width >= 1100, narrow: width < 375 }) : v;
  useLayoutEffect(() => {
    const host = ref.current,
      stage = board.current,
      bar = footer.current;
    if (!host || !stage || !bar) return undefined;
    const observer = new ResizeObserver(() => {
      resize(host.clientWidth);
      if (!fitted) return;
      // Use the same layout viewport as the interactive preview, including its exit bar.
      const height = Math.max(1, host.clientHeight - bar.offsetHeight);
      const inset = Number.parseFloat(getComputedStyle(stage).paddingTop);
      const scale = Math.min(1, Math.max(0, stage.clientHeight - 2 * inset) / height);
      stage.style.setProperty("--ui-stage-height", height + "px");
      stage.style.setProperty("--ui-stage-scale", String(scale));
    });
    observer.observe(host);
    if (fitted) {
      observer.observe(stage);
      observer.observe(bar);
    }
    return () => observer.disconnect();
  }, [fitted]);
  return (
    <div
      className="ui-workbench"
      data-small={small}
      ref={ref}
      onKeyDown={(e) => {
        if (e.defaultPrevented) return;
        if (e.key === "Escape" && !ref.current?.querySelector('[role="dialog"]:not([hidden])')) {
          p.onEscape?.();
          return;
        }
        if (
          !(e.ctrlKey || e.metaKey) ||
          e.key.toLowerCase() !== "z" ||
          e.altKey ||
          !(e.target instanceof Element) ||
          e.target.closest("input,textarea,select,[contenteditable]")
        )
          return;
        const act = e.shiftKey ? p.onRedo : p.onUndo;
        if (act) {
          e.preventDefault();
          act();
        }
      }}
    >
      {!p.focus && (
        <header className="ui-workhead">
          <strong className="ui-workbrand">
            <svg width="26" height="26" viewBox="0 0 26 26" fill="currentColor" aria-hidden="true">
              <path d="M12 1L1 18h11ZM15 6v12h10ZM0 20h26l-5 5H5Z" />
            </svg>
            {!small && "Keel"}
          </strong>
          {!small && p.title}
          <input
            className="ui-name"
            aria-label="Theme name"
            maxLength={42}
            value={p.name}
            onChange={(e) => p.rename(e.target.value)}
          />
          <div className="ui-tool-row">{p.actions}</div>
        </header>
      )}
      <div className="ui-desk">
        <aside className="ui-rail" hidden={p.focus}>
          {small ? (p.mobileRail ?? p.rail) : p.rail}
        </aside>
        <div className="ui-canvas" data-full={fitted && p.focus}>
          <div hidden={fitted && p.focus}>
            <div className="ui-workbar">{slot(p.toolbar)}</div>
            {slot(p.comparison)}
          </div>
          <div className="ui-board" data-fitted={fitted} ref={board}>
            {fitted ? (
              <>
                <div className="ui-stage" inert={miniature}>
                  {slot(p.children)}
                </div>
                {miniature && p.expandPreview && (
                  <button
                    type="button"
                    className="ui-preview-open"
                    tabIndex={-1}
                    aria-label={p.expandPreview.label}
                    onClick={p.expandPreview.open}
                  />
                )}
              </>
            ) : (
              slot(p.children)
            )}
          </div>
          <div className="ui-workbar" ref={footer}>
            {slot(p.footer)}
          </div>
        </div>
      </div>
    </div>
  );
}
export function Inspector({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = ref.current;
    d?.showModal();
    return () => d?.close();
  }, []);
  return (
    <dialog className="ui-inspector" aria-label={title} ref={ref} onCancel={close}>
      <header className="ui-workbar">
        <strong>{title}</strong>
        <Tool title="Close" icon="x" onPress={close} />
      </header>
      {children}
    </dialog>
  );
}
export function SampleFrame({
  caption,
  phone,
  children,
}: {
  caption?: string | undefined;
  phone: boolean;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="ui-sample" data-phone={phone}>
      {caption && <strong className="ui-cap">{caption}</strong>}
      {children}
    </div>
  );
}
export function SamplePage(p: {
  header: ReactNode;
  card: ReactNode;
  art: ReactNode;
  plot: ReactNode;
  list: ReactNode;
}): JSX.Element {
  const { form, theme } = useUi();
  return (
    <div className="ui-sample-page" data-group={theme.recipes.section.group}>
      <div className="ui-workbar">{p.header}</div>
      <div className="ui-sample-body" data-form={form}>
        <div className="ui-sample-card">
          {p.art}
          <div className="ui-sample-text">{p.card}</div>
        </div>
        <div className="ui-sample-side">
          <div className="ui-sample-card">
            <div className="ui-sample-text">{p.plot}</div>
          </div>
          {p.list}
        </div>
      </div>
    </div>
  );
}
export function LineSample({
  names,
  data,
}: {
  names: readonly string[];
  data: readonly (readonly number[])[];
}): JSX.Element {
  const [muted, set] = useState<readonly number[]>([]);
  return (
    <>
      <svg
        className="ui-plot"
        viewBox="0 0 360 155"
        role="img"
        aria-label={names.map((n, i) => n + " " + data[i]?.join(", ")).join(". ")}
      >
        {[6, 10, 14, 18].map((v) => (
          <g key={v} transform={"translate(0 " + (180 - v * 8.5) + ")"}>
            <text fill="currentColor" y={4}>
              {v}
            </text>
            <path d="M28 0H350" stroke="var(--ui-color-line)" />
          </g>
        ))}
        {[8, 10, 12, 14].map((v, i) => (
          <text key={v} x={12 + 99 * i} y={153} fill="currentColor">
            {String(v).padStart(2, "0")}:00
          </text>
        ))}
        {CHART_MARKS.map(({ marker, dash }, i) => {
          const line = data[i] ?? [],
            points = line.map((v, j) => [
              28 + (j * 322) / Math.max(1, line.length - 1),
              180 - v * 8.5,
            ]);
          return muted.includes(i) ? null : (
            <g
              key={marker}
              fill={"var(--ui-chart-" + (i + 1) + ",var(--ui-series-" + (i + 1) + "))"}
            >
              <polyline
                points={points.map((x) => x.join(",")).join(" ")}
                fill="none"
                stroke={"var(--ui-chart-" + (i + 1) + ",var(--ui-series-" + (i + 1) + "))"}
                strokeWidth={2.5}
                strokeDasharray={dash.join(" ")}
              />
              {points.map(([x, y]) => (
                <g transform={"translate(" + x + " " + y + ")"} key={x}>
                  {marker === "circle" ? (
                    <circle r="3.5" />
                  ) : marker === "square" ? (
                    <rect x="-3" y="-3" width="6" height="6" />
                  ) : (
                    <path d="M0 -4L4 4H-4Z" />
                  )}
                </g>
              ))}
            </g>
          );
        })}
      </svg>
      <div className="ui-tool-row">
        {names.map((name, i) => (
          <button
            type="button"
            className="ui-legend"
            aria-pressed={!muted.includes(i)}
            data-pressed={!muted.includes(i)}
            key={name}
            onClick={() => set(muted.includes(i) ? muted.filter((x) => x !== i) : [...muted, i])}
          >
            <span
              style={{ color: "var(--ui-chart-" + (i + 1) + ",var(--ui-series-" + (i + 1) + "))" }}
            >
              {["●", "■", "▲"][i]}
            </span>{" "}
            {name}
          </button>
        ))}
      </div>
    </>
  );
}

export function SampleRow({ children, last }: { children: ReactNode; last: boolean }): JSX.Element {
  const { theme } = useUi();
  return (
    <div className="ui-sample-row" data-separator={last ? "none" : theme.recipes.row.separator}>
      {children}
    </div>
  );
}
export function SamplePair({ children }: { children: ReactNode }): JSX.Element {
  return <div className="ui-sample-pair">{children}</div>;
}

/** Fixed, colourful artwork for comparing the same material over sand, shallows and deep water. */
export function MapSample({
  header,
  children,
}: {
  header: ReactNode;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="ui-map-sample" data-full={!children}>
      <div className="ui-workbar">{header}</div>
      <svg
        className="ui-atlas"
        viewBox="0 0 400 240"
        preserveAspectRatio="xMidYMid slice"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <rect width="400" height="240" fill="#10365b" />
        <path d="M-5 202Q64 129 114 130T238 59T405 -7V-10H-5Z" fill="#175781" />
        <path d="M-5 181Q50 94 118 105T218 43T337 -6H-5Z" fill="#1288a2" />
        <path d="M-5 141Q26 80 96 87T185 47T247 -6H-5Z" fill="#47c8c0" />
        <path d="M-5 109Q40 52 95 66T160 41T195 -6H-5Z" fill="#9fe7d2" />
        <path
          d="M-5 80C65 13 113 98 144 15L162 -6H-5Z"
          fill="#f3d9a1"
          stroke="#fff4d8"
          strokeWidth="4"
        />
        <path d="M-5 59C32 19 95 69 117 28L138 -6H-5Z" fill="#8cbf9b" />
        <path d="M-5 33C30 7 78 44 100 -6H-5Z" fill="#559986" />
        <path d="M28 247Q73 203 159 203T282 140T410 58V247Z" fill="#155f83" />
        <path d="M89 247C132 215 210 239 274 183S311 132 410 81V247Z" fill="#138fa3" />
        <path d="M168 247C218 215 245 245 317 164Q365 107 410 120V247Z" fill="#48ccc0" />
        <path d="M226 247C264 210 305 219 334 171Q362 133 410 138V247Z" fill="#c2edd4" />
        <path
          d="M266 247Q282 221 321 210C367 200 341 137 410 153V247Z"
          fill="#f8dfa7"
          stroke="#fff3cd"
          strokeWidth="4"
        />
        <path d="M309 247Q366 221 372 186T410 172V247Z" fill="#91bd8e" />
        <g fill="none" stroke="#ecfffd" opacity=".27" strokeWidth=".8">
          <path d="M-4 153Q31 88 102 95T203 44T289 -6M116 247C194 220 234 242 301 169T410 100" />
          <path d="M-5 119Q26 70 95 77T174 43T218 -6M185 247Q285 231 326 166T410 129" />
          <path
            d="M0 50H400M0 120H400M0 190H400M60 0V240M130 0V240M200 0V240M270 0V240M340 0V240"
            strokeDasharray="2 4"
          />
        </g>
        <path d="M202 5C212 39 184 75 225 91S320 43 327 6L348 -7H211Z" fill="#1e90a2" />
        <path d="M218 -6C263 33 177 59 228 80S323 12 315 -6Z" fill="#6ed9c1" />
        <path
          d="M235 -6C270 42 204 45 235 67S308 16 302 -6Z"
          fill="#ffe2a3"
          stroke="#fff4d4"
          strokeWidth="4"
        />
        <path d="M252 -6C288 34 225 58 256 49Q285 36 291 -6Z" fill="#88b88d" />
        <path
          d="M48 87L83 158L203 128L273 163L354 92"
          fill="none"
          stroke="#0f395e"
          strokeWidth="6"
          strokeLinejoin="round"
          opacity=".4"
        />
        <path
          d="M48 87L83 158L203 128L273 163L354 92"
          fill="none"
          stroke="#ffd076"
          strokeWidth="3.5"
          strokeLinejoin="round"
          strokeDasharray="8 5"
        />
        <g fill="#e88c36" stroke="#fff" strokeWidth="3">
          <circle cx="48" cy="87" r="6" />
          <circle cx="83" cy="158" r="5" />
          <circle cx="203" cy="128" r="5" />
          <circle cx="273" cy="163" r="5" />
          <circle cx="354" cy="92" r="6" />
        </g>
        <g transform="translate(40 199)">
          <circle r="16" stroke="#d4f4ff" fill="#09314f" fillOpacity=".72" />
          <path d="M0 -11L4 2L0 0L-4 2Z" fill="white" />
          <path d="M0 11L4 2L0 0L-4 2Z" fill="#7ec7dc" />
        </g>
      </svg>
      {children && <div className="ui-sample-text">{children}</div>}
    </div>
  );
}
export function download(name: string, data: unknown): void {
  const a = document.createElement("a");
  a.download = name;
  const text = typeof data === "string";
  a.href = URL.createObjectURL(
    new Blob([text ? data : JSON.stringify(data, null, 2)], {
      type: text ? "text/plain" : "application/json",
    }),
  );
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
