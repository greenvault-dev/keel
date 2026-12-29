import {
  calibration,
  createVelocityTracker,
  pressFrame,
  runSpring,
  SWIPE_IDLE,
  type SwipeEvent,
  type SwipeSide,
  swipeStep,
} from "@keel-kit/motion";
import * as U from "@keel-kit/ui-contracts";
import {
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type JSX,
  type PointerEvent,
  type ReactNode,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { usePart, useUi } from "./provider.tsx";
import { useTabStop } from "./tab-stop.ts";

interface PressOptions {
  disabled?: boolean;
  busy?: boolean;
  onPress?(): void;
  onPeek?(this: void): void;
  onMenu?(this: void): void;
  onLongPress?(): void;
  onCancel?(): void;
}
type Off = Pick<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "disabled" | "aria-disabled" | "onFocus" | "onBlur"
>;
/**
 * For a control that can turn off under the focus, such as one that does its work once. It stays where the keyboard
 * was until the focus moves on, and is off for everyone all the same.
 */
export function useOff(off: boolean | undefined, busy?: boolean): Off {
  const focused = useRef(false),
    [, redraw] = useState(0);
  const held = !!off && focused.current;
  return {
    disabled: !!off && !held,
    "aria-disabled": held || busy || undefined,
    onFocus() {
      focused.current = true;
    },
    onBlur() {
      focused.current = false;
      if (off) redraw((n) => n + 1);
    },
  };
}
interface PressResult {
  state: string;
  handlers: HTMLAttributes<HTMLElement>;
  cancel(): void;
}
export function usePress(p: PressOptions, kind: U.PressProps["kind"] = "control"): PressResult {
  const { clock, haptics, prefs, paced, scheduler } = useUi(),
    [state, set] = useState("rest"),
    timer = useRef<() => void>(() => {}),
    eaten = useRef(false),
    active = useRef(false);
  const off = p.disabled || p.busy;
  function context(event: { currentTarget: HTMLElement; preventDefault(): void }) {
    if (off || event.currentTarget.closest(".ui-menu-target")) return;
    if (p.onMenu || p.onPeek) {
      event.preventDefault();
      if (!eaten.current) (p.onMenu ?? p.onPeek)?.();
    }
  }
  const control = useRef<HTMLElement | null>(null);
  const feedback = useMemo(
    () =>
      runSpring(
        scheduler,
        (scale) => {
          if (control.current) control.current.style.scale = scale === 1 ? "" : String(scale);
        },
        1,
      ),
    [scheduler],
  );
  useLayoutEffect(() => {
    if (prefs.reducedMotion || off) feedback.jump(1);
    return () => feedback.stop();
  }, [feedback, prefs.reducedMotion, off]);
  useLayoutEffect(() => () => timer.current(), []);
  function release() {
    timer.current();
    active.current = false;
    set("rest");
    if (feedback.target !== 1) feedback.to(1, paced(calibration.SPRINGS.pressOut));
  }
  function cancel() {
    if (active.current) {
      release();
      eaten.current = true;
      p.onCancel?.();
    }
  }
  return {
    state,
    cancel,
    handlers: {
      onPointerDown(e) {
        if (off || e.button !== 0) return;
        timer.current();
        active.current = true;
        eaten.current = false;
        set("pressed");
        const el = e.currentTarget,
          frame = pressFrame(
            kind,
            { w: el.offsetWidth, h: el.offsetHeight },
            calibration.LONG_PRESS_MS,
          );
        control.current = el;
        if (!prefs.reducedMotion && frame.scale !== 1)
          feedback.to(frame.scale, paced(calibration.SPRINGS.pressIn));
        if (p.onLongPress || p.onPeek || kind === "row")
          timer.current = clock.setTimeout(() => {
            eaten.current = true;
            set("held");
            haptics.play("longPress");
            if (p.onLongPress) p.onLongPress();
            else p.onPeek?.();
          }, calibration.LONG_PRESS_MS);
      },
      onPointerUp: release,
      onPointerCancel: cancel,
      onPointerLeave: cancel,
      onContextMenu(e) {
        if (!e.shiftKey) context(e);
      },
      onKeyDown(e) {
        if (U.menuShortcut(e)) context(e);
      },
      onClick(e) {
        if (off || eaten.current) {
          e.preventDefault();
          eaten.current = false;
          return;
        }
        p.onPress?.();
      },
    },
  };
}
export function Row<R extends U.UiRegistry>(
  p: U.RowProps<R> & { registry: R; icon(id?: string): ReactNode },
): JSX.Element {
  const { formatter, text, theme, haptics, scheduler, row, rows } = useUi(),
    tabIndex = useTabStop(),
    id = useId(),
    state = useRef(SWIPE_IDLE),
    tracker = useRef(createVelocityTracker());
  const [phase, set] = useState("rest"),
    face = useRef<HTMLDivElement>(null),
    left = useRef<HTMLDivElement>(null),
    right = useRef<HTMLDivElement>(null);
  const spring = useMemo(
    () =>
      runSpring(
        scheduler,
        (x) => {
          if (!face.current) return;
          face.current.style.transform = "translateX(" + x + "px)";
          face.current.dataset["moved"] = String(Math.abs(x) > 1);
        },
        0,
      ),
    [scheduler],
  );
  const press = usePress(
    {
      ...p,
      busy: !!p.loading,
      onPress() {
        if (state.current.side) step({ kind: "close" });
        else p.onOpen?.();
      },
    },
    "row",
  );
  const actions = U.rowActions(p.registry, p.kind);
  const offered = (a: U.KeyedRowAction<R>) => p.offered?.includes(a.key);
  const sides = { lead: actions.leading.filter(offered), trail: actions.trailing.filter(offered) };
  function step(event: SwipeEvent, e?: PointerEvent) {
    const g = {
      width: face.current?.offsetWidth ?? 0,
      ...(sides.lead.length
        ? { lead: { rest: left.current?.offsetWidth ?? 0, edge: U.edgeArms(sides.lead) } }
        : {}),
      ...(sides.trail.length
        ? { trail: { rest: right.current?.offsetWidth ?? 0, edge: U.edgeArms(sides.trail) } }
        : {}),
    };
    const result = swipeStep(state.current, event, g);
    state.current = result.state;
    const { side, phase: next } = result.state;
    set(
      next === "armed"
        ? "armed"
        : next === "open"
          ? "open"
          : next === "committed"
            ? "leaving"
            : "rest",
    );
    if (next === "open" && side && event.kind === "settled") {
      row({ type: "open", id, side });
      p.onSwipeOpen?.(side);
    }
    if (next === "idle" && event.kind === "settled") {
      row({ type: "close", id });
      p.onSwipeClose?.();
    }
    for (const f of result.effects)
      switch (f.kind) {
        case "claim":
          press.cancel();
          if (e && !e.currentTarget.hasPointerCapture(e.pointerId) && e.nativeEvent.isTrusted)
            e.currentTarget.setPointerCapture(e.pointerId);
          if (state.current.from !== "open") row({ type: "away" });
          break;
        case "haptic":
          haptics.play(f.haptic);
          break;
        case "follow":
          spring.to(f.to, f.spring);
          break;
        case "settle":
          spring.to(f.to, f.spring, {
            velocity: f.velocity,
            onRest: () => step({ kind: "settled" }),
          });
          break;
        case "commit": {
          const a = sides[f.side][0];
          if (a) {
            row({ type: "gone", id });
            p.onAction?.(a.key);
            if (a.commit !== "remove") {
              spring.jump(0);
              step({ kind: "reset" });
              // The remaining settle effect moves a removed row past the edge.
              return;
            }
          }
          break;
        }
      }
  }
  const close = useRef(() => step({ kind: "close" }));
  close.current = () => step({ kind: "close" });
  useLayoutEffect(() => {
    rows.set(id, () => close.current());
    return () => {
      rows.delete(id);
      row({ type: "gone", id });
      spring.stop();
    };
  }, [rows, row, id, spring]);
  const off = p.disabled || p.loading;
  function tray(side: SwipeSide) {
    const open = phase === "open" && state.current.side === side;
    return (
      <div
        ref={side === "lead" ? left : right}
        className="ui-tray"
        data-side={side}
        data-open={open}
        inert={!open}
      >
        {sides[side].map((a) => {
          const action = U.actionFace(a, !!p.toggled?.some((k) => k === a.key));
          return (
            <button
              key={a.key}
              type="button"
              className="ui-action"
              disabled={off}
              data-tone={a.tone}
              data-part={a.key}
              onClick={() => {
                step({ kind: "close" });
                p.onAction?.(a.key);
              }}
            >
              {p.icon(action.icon)}
              {text(action.label)}
            </button>
          );
        })}
      </div>
    );
  }
  const { state: status, facts } = U.rowNameParts(
    formatter,
    p.registry,
    p,
    theme.vocabulary.timeStyle,
  );
  const name = U.rowAccessibleName(text, formatter, p.title, status, facts);
  const lead = p.lead,
    trail = p.trail;
  const label = p.disabled
    ? "disabled"
    : p.loading
      ? "loading"
      : phase !== "rest"
        ? phase
        : press.state !== "rest"
          ? press.state
          : p.selected
            ? "selected"
            : p.current
              ? "current"
              : p.unseen
                ? "unseen"
                : "rest";
  return (
    <div
      {...usePart("row", label, p.anchor)}
      id={id}
      role={p.role ?? "listitem"}
      aria-label={name}
      data-size={p.size}
      data-kind={p.kind}
      aria-disabled={p.disabled}
      aria-busy={p.loading}
      aria-current={p.current}
      aria-expanded={p.expanded}
      aria-level={p.level}
      aria-selected={p.selected}
    >
      {tray("lead")}
      {tray("trail")}
      <div
        ref={face}
        className="ui-row-face"
        data-part="face"
        role="button"
        tabIndex={off ? -1 : (tabIndex ?? 0)}
        {...press.handlers}
        onKeyDown={(e) => {
          if (off) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            p.onOpen?.();
          }
          if (e.key === "Escape") step({ kind: "close" });
          press.handlers.onKeyDown?.(e);
          if (e.key === "ArrowRight" || e.key === "ArrowLeft") p.onExpand?.(e.key === "ArrowRight");
        }}
        onPointerDown={(e) => {
          if (off || e.button !== 0) return;
          press.handlers.onPointerDown?.(e);
          tracker.current.reset();
          tracker.current.add(e.clientX, e.clientY, scheduler.now());
          step({ kind: "down", x: e.clientX, y: e.clientY });
        }}
        onPointerMove={(e) => {
          if (off || !e.buttons) return;
          tracker.current.add(e.clientX, e.clientY, scheduler.now());
          step({ kind: "move", x: e.clientX, y: e.clientY, shown: spring.value }, e);
        }}
        onPointerUp={(e) => {
          press.handlers.onPointerUp?.(e);
          step({
            kind: "up",
            vx: tracker.current.velocity(scheduler.now()).x,
            shown: spring.value,
          });
        }}
        onPointerCancel={() => {
          press.cancel();
          step({ kind: "cancel" });
        }}
      >
        {lead &&
          (lead.type === "tile" ? (
            <span className="ui-tile" data-tone={lead.tone}>
              {p.icon(lead.icon)}
            </span>
          ) : "icon" in lead ? (
            p.icon(lead.icon)
          ) : lead.type === "code" ? (
            text(lead.code)
          ) : lead.type === "select" ? (
            lead.on ? (
              "✓"
            ) : (
              "○"
            )
          ) : lead.type === "avatar" ? (
            lead.src ? (
              <img className="ui-avatar" src={lead.src} alt={text(lead.label)} />
            ) : (
              text(lead.label).slice(0, 1)
            )
          ) : lead.type === "swatch" ? (
            <span
              className="ui-swatch"
              style={{
                background:
                  "hex" in lead.color
                    ? lead.color.hex
                    : "var(--ui-series-" + (lead.color.series + 1) + ")",
              }}
            />
          ) : null)}
        {status && (
          <span className="ui-status-mark" data-tone={status.tone}>
            {theme.vocabulary.stateForm === "word" ? text(status.word) : status.code}
          </span>
        )}
        <div className="ui-grow">
          <span className="ui-row-title">{text(p.title)}</span>
          {facts.length > 0 && (
            <div className="ui-muted">
              {formatter.list(
                facts.map((f) => text(f)),
                "unit",
              )}
            </div>
          )}
        </div>
        {trail?.type === "chevron"
          ? "›"
          : trail?.type === "check"
            ? "✓"
            : trail?.type === "badge"
              ? formatter.count(trail.count)
              : trail?.type === "switch"
                ? trail.checked
                  ? "●"
                  : "○"
                : null}
      </div>
    </div>
  );
}
/** How far an arrow key moves a sash, in px, alone and with Shift. */
const SASH_STEP = 16,
  SASH_LEAP = 64;
export function Sash(p: U.SashProps): JSX.Element {
  const { text } = useUi(),
    [drag, set] = useState<number | null>(null),
    vertical = p.orientation !== "horizontal";
  const coord = (e: PointerEvent) => (vertical ? e.clientX : e.clientY);
  function end() {
    if (drag !== null) {
      set(null);
      p.onDragEnd();
    }
  }
  return (
    <div
      {...usePart(
        "sash",
        p.disabled
          ? "disabled"
          : drag !== null
            ? "dragging"
            : p.atMinimum
              ? "at-minimum"
              : p.atMaximum
                ? "at-maximum"
                : "rest",
      )}
      role="separator"
      aria-label={text(p.label)}
      aria-orientation={p.orientation ?? "vertical"}
      aria-valuenow={p.value?.now}
      aria-valuemin={p.value?.min}
      aria-valuemax={p.value?.max}
      tabIndex={p.disabled ? -1 : 0}
      onDoubleClick={() => {
        if (!p.disabled) p.onReset?.();
      }}
      onPointerDown={(e) => {
        if (!p.disabled) {
          if (e.nativeEvent.isTrusted) e.currentTarget.setPointerCapture(e.pointerId);
          set(coord(e));
          p.onDragStart();
        }
      }}
      onPointerMove={(e) => {
        if (drag !== null) p.onDrag(coord(e) - drag);
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={(e) => {
        if (p.disabled) return;
        if (e.key === "Enter") p.onReset?.();
        const step = e.shiftKey ? SASH_LEAP : SASH_STEP,
          toward = p.reversed ? -1 : 1,
          { value } = p;
        const delta =
          e.key === "ArrowLeft" || e.key === "ArrowUp"
            ? -step
            : e.key === "ArrowRight" || e.key === "ArrowDown"
              ? step
              : value && e.key === "Home"
                ? (value.min - value.now) * toward
                : value && e.key === "End"
                  ? (value.max - value.now) * toward
                  : undefined;
        if (delta === undefined) return;
        e.preventDefault();
        p.onDragStart();
        p.onDrag(delta);
        p.onDragEnd();
      }}
    />
  );
}
