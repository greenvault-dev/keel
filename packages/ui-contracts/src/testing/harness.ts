// ui-contracts/testing/harness (neutral, types only): what every renderer's test harness implements. Each
// renderer publishes its own harness against these types, and the conformance suites (a separate tooling
// package, not published yet) run on it, so no runtime package imports the conformance tooling. How the harness
// reaches each state no prop can reach is in ./specimens (HARNESS_STEPS, each specimen's `how`). The fake types
// come from their owners.

import type { FakeClock } from "@keel-kit/base/testing/clock";
import type { Formatter } from "@keel-kit/copy";
import type { FakeScheduler } from "@keel-kit/motion/testing/frame-scheduler";
import type { RecordingHaptics } from "@keel-kit/motion/testing/haptics";
import type { Mode } from "@keel-kit/tokens";
import type { Form, PointerKind, PrimitiveId } from "../primitives.ts";
import type { PrimitiveProps, SheetProps } from "../props.ts";
import type { UiRegistry } from "../registry.ts";
import type { ScrollMemory } from "../seams.ts";
import type { FakeMaterialHost } from "./material-host.ts";
import type { FakePreferenceSource } from "./preference-source.ts";
import type { FakeViewport } from "./viewport.ts";

/** One node of a rendered accessibility tree, the same shape on every platform. */
export interface AccessibleNode {
  readonly role: string | null;
  readonly name: string;
  /** Its states, sorted: "checked", "disabled", "expanded", "selected", "busy", ... */
  readonly states: readonly string[];
  /** The actions assistive technology can take on it, sorted. */
  readonly actions: readonly string[];
  readonly children: readonly AccessibleNode[];
}

/** One sample of a pointer trace: time in ms from the trace's start, position in px from the target's origin. */
export interface PointerSample {
  readonly t: number;
  readonly x: number;
  readonly y: number;
  readonly type: "down" | "move" | "up" | "cancel";
}

/** A recorded pointer gesture, replayed against a rendered part. */
export type PointerTrace = readonly PointerSample[];

/** A primitive the harness rendered, and how a suite drives and reads it. `part` names a contract part. */
export interface RenderedSpecimen {
  /** Drive a named specimen state through real input, callbacks or injected seams. */
  drive(state: string): Promise<void>;
  /** Virtual lists only. Measure the signed drift of the visible anchor in pixels. */
  drift?(operation: "prepend" | "append" | "repin" | "resize" | "resize-away"): Promise<number>;
  a11y(): AccessibleNode;
  /** The contract attributes on a part (`data-state`, the recipe attributes, ...). */
  attributes(part?: string): Readonly<Record<string, string>>;
  /** A part's box in px. */
  box(part?: string): { readonly w: number; readonly h: number };
  press(part?: string): Promise<void>;
  /** A key press with the focused part as target, by `key` value (Enter, Escape, ArrowDown, ...). */
  key(k: string): Promise<void>;
  pointer(t: PointerTrace, part?: string): Promise<void>;
  /** A press outside everything rendered. */
  outside(): Promise<void>;
  /** The part that holds focus, or null. */
  focused(): string | null;
  /**
   * The events the primitive emitted, in order, by their contract names (CONTRACTS[id].events); each reached
   * its owner through the callback prop eventProp(id, name), with the callback's argument as the payload.
   */
  events(): readonly { readonly name: string; readonly payload?: unknown }[];
  unmount(): void;
}

/** What a render runs under: the theme, mode, form and pointer, and every seam as a fake. */
export interface HarnessContext {
  readonly themeId: string;
  readonly mode: Mode;
  readonly form: Form;
  readonly pointer: PointerKind;
  readonly scheduler: FakeScheduler;
  readonly viewport: FakeViewport;
  readonly prefs: FakePreferenceSource;
  readonly haptics: RecordingHaptics;
  readonly clock: FakeClock;
  readonly formatter: Formatter;
  readonly materials: FakeMaterialHost;
  readonly scrollMemory: ScrollMemory;
}

/** A renderer's test harness: renders one primitive, or a stack of sheets, with a registry R. */
export interface RendererHarness<R extends UiRegistry> {
  readonly platform: "web" | "native";
  render<P extends PrimitiveId>(
    id: P,
    props: PrimitiveProps<R>[P],
    ctx: HarnessContext,
  ): Promise<RenderedSpecimen>;
  renderStack(layers: readonly SheetProps[], ctx: HarnessContext): Promise<RenderedSpecimen>;
}
