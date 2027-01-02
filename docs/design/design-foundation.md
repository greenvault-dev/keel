# Design foundation

This domain lets one product define a design language and have it applied everywhere. A theme is a versioned JSON document. Renderers draw primitives whose contracts live in neutral packages, and guards stop app code from styling outside those primitives. Every design decision lives in a renderer-neutral core (tokens, motion, icons, ui-contracts, theme). Each renderer translates these decisions into platform controls. Each fact has one owner. Closed enums are declared `as const` and checked total with `satisfies`; an exported table under isolatedDeclarations takes the check as a separate `satisfies` statement. A stored document never silently falls back to a default: every retired value names its replacement. Calibration measured on a real iPhone (gesture thresholds, springs, hit targets) is not themeable. Every seam is injected and has a contract-kit contract.

## Packages

| Package | Layer | Wave | Purpose |
|---|---|---|---|
| tokens | core | 1 | Colour maths, palette generators and the closed token vocabulary every theme fills. |
| motion | core | 1 | Pure motion kernel: springs, rubber band, fling, velocity, detents, swipe reducer, press frames, morph plans, and the layout maths under ./layout. |
| icons | core | 1 | Platform-neutral glyph path data with a closed base set and defineIcons for project sets. |
| ui-contracts | core | 4 | Single owner of every primitive's typed contract: ids, closed variants, states, neutral props, registry types using copy's Label; the headless reducers and the composer's Return table; UI runtime seams (incl. ScrollMemory and Highlighter) and the RendererHarness types at ./testing/harness. |
| theme | core | 5 | The design language as a versioned ThemeDocument, with migration, parsing, completeness and contrast checks, and per-renderer projections. |
| figures | core | 5 | Small figures as plain drawings in the project's own colours, and a drawing as an SVG string. |
| ui-guard | tooling | 5 | Rule pack on guards that turns "app code uses primitives only" into a failing check, with ESLint, oxlint and Stylelint rules. |
| ui-conformance | tooling | 6 | Suites every renderer and theme must pass: rendererContract, per-primitive cases, accessibility-tree parity, TRACES and harness fakes; harness types from ui-contracts. |
| ui-web | surface | 6 | React DOM renderer: createUi(registry) primitives that satisfy the contracts, layered CSS, terminal, editor and markdown subpaths. |
| theme-studio | tooling | 8 | Mountable surface and CLI for authoring and checking a design language across themes, modes and forms. |
| ui-apple | surface | 9 | SwiftUI and UIKit transcript and message actions. |
| ui-compose | surface | 9 | Jetpack Compose transcript and message actions. |

Every pnpm package declares `keel.layer` and a per-subpath `keel.platforms` map. zod 4 is a peer dependency. Expected failures return `Result` from result. Only `InvariantError` is thrown, and only for programmer bugs such as an invalid typed literal.

### tokens

- **What it is**: It owns colour maths (OKLCH, contrast, compositing, legibility adjustment), the ramp and series generators, and the closed token vocabulary: colour roles, status tones, shape roles, text roles, space steps, durations, elevation, density and materials. `resolveTokens` turns a few seeds into a full token set for one mode. Two projections are generated from that one value, CSS variables and native values, so neither platform parses the other's strings. Its closed sets are frozen at load, so no importer can change them.
- **Public surface** (all neutral; the root imports no zod; `./color` holds the maths alone: its only import is `result/invariant`, for `InvariantError`; the root re-exports it; `./schema` holds `TokenSeedsSchema` and is the only entry that imports zod; `./fixtures` holds golden data):
```ts
export type Hex = `#${string}`; export const MODES = ["light","dark"] as const; // Mode
export interface Oklch { readonly l: number; readonly c: number; readonly h: number }
export function toOklch(hex: Hex): Oklch; export function toHex(c: Oklch): Hex;   // sRGB, gamut-mapped by chroma
export function parseHex(s: string): Hex | null;          // strict #rrggbb narrowing, either case, returns lowercase
export function contrastRatio(fg: Hex, bg: Hex): number;  // WCAG 2.x
export function over(fg: Hex, alpha: number, bg: Hex): Hex;
export function deltaEOk(a: Hex, b: Hex): number;         // OKLab Euclidean distance x 100: black to white is 100
export function legibleOn(color: Hex, ground: Hex, min: 3 | 4.5): Hex;            // moves OKLCH L only
export interface HueSeed { readonly hue: number; readonly chroma: number }        // OKLCH hue and peak chroma
export type Ramp = readonly [Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex, Hex];
export const RAMP_SYSTEMS = ["oklch","cubehelix"] as const;                        // RampSystem
export function generateRamp(system: RampSystem, seed: HueSeed, mode: Mode): Ramp; // 12 steps on one lightness curve per mode
export function generateSeries(count: number, mode: Mode, minDistance?: number): readonly Hex[]; // default 8
export const COLOR_ROLES = ["bg","bg-raised","bg-elevated","bg-inset","fg","fg-muted","fg-subtle","line",
  "line-strong","accent","accent-fill","accent-ink","accent-soft","focus","scrim","selection"] as const;
export const STATUS_TONES = ["neutral","success","warning","danger","info"] as const;
export const STATUS_PARTS = ["fg","fill","ink","soft"] as const;   // StatusColors = Record<StatusPart, Hex>
export const SHAPE_ROLES = ["inline","control","field","row","card","surface","pill"] as const;
export const TEXT_ROLES = ["caption","footnote","label","body","callout","headline","title3","title2","title1","display","mono"] as const;
export const FONT_ROLES = ["text","display","mono"] as const; export const FONT_WEIGHTS = [100, …, 900] as const;
export const SPACE_STEPS = [0,1,2,3,4,5,6,8,10,12,16] as const;   // multiples of the space unit
export const DURATIONS = ["instant","fast","base","slow"] as const;
export const DURATION_SCALE_NAMES = ["brisk","standard","calm"] as const;
export const DURATION_SCALES: Readonly<Record<DurationScale, Readonly<Record<Duration, number>>>>; // ms
export const ELEVATIONS = ["flat","low","mid","high"] as const;
export const ELEVATION_STYLES = ["none","soft","crisp"] as const;
export const DENSITIES = ["compact","comfortable","spacious"] as const;
export const MATERIALS = ["solid","hairline","frost"] as const;
export const MATERIAL_SURFACES = ["bar","sheet","popover","peek","menu","drawer","notice","card","toolbar"] as const;
// each set has its derived union: ColorRole, StatusTone, StatusPart, ShapeRole, TextRole, FontRole, FontWeight,
// SpaceStep, Duration, DurationScale, Elevation, ElevationStyle, Density, Material, MaterialSurface
export interface FontFace { readonly family: string; readonly fallback: readonly string[]; readonly native?: string }
export interface ShapeSeeds { control: number; field: number; row: number; card: number; surface: number; concentric: boolean }
export interface TokenSeeds {
  readonly color: { system: RampSystem; neutral: HueSeed; accent: HueSeed; status: Record<Exclude<StatusTone,"neutral">, number>;
    series: number; pin?: Partial<Record<Mode, Partial<Record<ColorRole, Hex>>>>;   // exact hex, still checked
    scrimOpacity?: Partial<Record<Mode, number>> };                                  // exact, 0 to 1
  readonly type: { text: FontFace; display: FontFace; mono: FontFace; base: number; ratio: number;
    weights: { body: FontWeight; label: FontWeight; title: FontWeight } };
  readonly shape: ShapeSeeds;
  readonly space: { unit: 2 | 4; density: Density };
  readonly elevation: ElevationStyle;            // the only home of elevation
  readonly duration: DurationScale;
}
export interface Tokens {                        // one mode; both projections are generated from it
  mode: Mode; color: Record<ColorRole, Hex>; status: Record<StatusTone, StatusColors>; series: readonly Hex[];
  scrimOpacity: number; font: Record<FontRole, FontFace>; text: Record<TextRole, TextStyle>;   // TextStyle: font, size, lineHeight, weight
  radius: Record<ShapeRole, number>; concentric: boolean; space: Record<SpaceStep, number>; density: Density;
  size: SizeTokens; duration: Record<Duration, number>; elevation: Record<Elevation, readonly ShadowLayer[]>;
}                                                // SizeTokens: controlSm, controlMd, controlLg, row (px)
export function resolveTokens(seeds: TokenSeeds, mode: Mode): Tokens;
export function nestedRadius(outer: number, inset: number): number;   // concentric inner corner, floor 2 px
export const PILL_RADIUS = 9999;
export type ColorRef = ColorRole | `${StatusTone}.${StatusPart}`;
export interface ContrastFloor { readonly fg: ColorRef; readonly bg: ColorRef; readonly min: 3 | 4.5 | 7 }
export const CONTRAST_FLOORS: readonly ContrastFloor[];  // one role-pair table (7 / 4.5 / 3), not per theme
export function contrastReport(t: Tokens): readonly { floor: ContrastFloor; ratio: number; pass: boolean }[];
export function toCssVariables(t: Tokens): Readonly<Record<`--ui-${string}`, string>>;   // every field, concentric and density included
export function toNativeTokens(t: Tokens): NativeTokens;   // hex and rgba() strings, numbers, RN boxShadow layers
// ./schema
export const TokenSeedsSchema: z.ZodType<TokenSeeds>;     // strict; a colour is #rrggbb in either case and is stored lowercase; z.toJSONSchema keeps every rule
// ./fixtures  RAMP_FIXTURES, WCAG_PAIRS, PINNED_PALETTE, PINNED_SCRIM_OPACITY, SAMPLE_SEEDS
```
  `parseHex` returns `Hex | null` because it is a narrowing parse with a single miss, like parseCursor, not an expected failure; callers treat a miss as "no colour". `resolveTokens` picks roles from the neutral and accent ramps, lets pins win unchanged (lowercased), and moves every unpinned colour, status parts included, in lightness by the smallest step at which all of its floors in CONTRAST_FLOORS hold at once, so a report on unpinned seeds is clean; a pin that misses is reported, never adjusted. The focus ring follows the accent fill, pinned or moved, unless focus is pinned. The washes and raised grounds (bg-raised, bg-elevated, bg-inset, accent-soft, selection and every status soft) sit just off the page ground; every unpinned one keeps at least its contrast with the neutral ramp's own ground, and never less than 1.03 (the ramps alone give at least 1.034 across the seed range), on any page ground. On a pinned ground it is placed at that separation on the same side unless that side is clamped at black or white, where it goes to the other side, so it stays visible on a black or white ground. Text set on a wash may push it only further from the ground. On a mid-tone ground where text needing the wash sits on both of its sides, no colour clears every floor: the wash keeps its separation and the text floor it misses is in the report, which happens only where neither black nor white reaches 7 on the ground. A pinned wash is the caller's and is not held apart. On a pinned ground the washes also take its tint, by kind. The neutral washes (bg-raised, bg-elevated, bg-inset and the neutral status soft) take the ground's OKLCH hue and chroma, so a raised ground on a cream page is a lighter cream, not a grey. The hued washes (accent-soft, selection and the success, warning, danger and info softs) keep their own hue, which is what makes them read as accent or status, and take the ground's chroma where it is larger than their own, so they are never duller than the page; a hued wash below chroma 0.005 has no hue worth keeping and counts as neutral, so a grey accent's washes take the ground's tint. Lightness is solved on the colour the wash becomes, so the contrast holds exactly. Where sRGB cannot hold the chroma at the wash's lightness, chroma gives way and lightness and hue stay, as everywhere in this package. A ground no more colourful than the neutral ramp's own ground, a pure grey among them, leaves every wash as the ramps pick it, and an unpinned ground leaves them untouched. A pinned ground moves only the washes: lines and text follow the neutral seed and keep its hue, so a theme tinted throughout gives the neutral seed the ground's hue as well (on the cream `#f5efe0` with the neutral seed at its hue 88.7 and chroma 0.02, `line` is `#dad6cb` and `fg` `#26241f`; with the sample seed's hue 250 they are `#d2d6db` and `#222427`). The schema lowercases a pinned colour, and `resolveTokens` lowercases pins in seeds that skipped the schema. A malformed hex literal, a non-finite colour coordinate or opacity, or a bad series count is a bug and throws `InvariantError`.
- **Depends on**: result (InvariantError). zod is a peer, marked optional because only `./schema` imports it; it is installed anyway, as result declares it a required peer, and what tokens guarantees is that its root never loads it; `.oxlintrc.json` forbids it everywhere else in `src`, and a test walks the root's imports from `src/index.ts` and fails on any zod import.
- **Injected seams**: none. All functions are pure. Font files load through ui-contracts' FontSource, and FontFace only names them.
- **Conformance kit**: no seam, so no `./testing`. Golden fixtures in `./fixtures` (each seed gives 12 hex values per system and mode), every step of both systems on the per-mode lightness curve, contrastRatio against published WCAG pairs, legibleOn (meets min and moves only L), and a toOklch/toHex round trip. A clean contrast report across a grid of seeds in both systems and modes, and on pinned grounds. On tinted pinned grounds (a cream, a tinted dark, a saturated light and a saturated dark), measured hue and chroma of the neutral washes against the ground (within 4 degrees and 0.003), the kept contrast, status washes in their own hue, and the gamut case; on pure grey and unpinned grounds, golden wash values; on mid-tone grounds, grey and tinted, in both modes, every derived surface at its separation (before that rule, up to 120 of 420 tinted dark mid-tone grounds had a surface below 1.03, down to 1.000, unreported; now the least is 1.037 in light and 1.054 in dark); warm lines and text from a neutral seed in the ground's hue. A sweep of 2,852 pinned grounds, grey and tinted, in both modes on which black or white reaches 7.3 measured a clean report on every one; it is a measurement, not a test. A pin fixture reproduces the committed colours and scrim opacities of mobile-code's default palette exactly. A type test checks that DURATION_SCALES is total.
- **Lineage**:
  - nestfinder `packages/theme/src/systems/{oklch,cubehelix,status}.ts, contrast.ts, emit.ts`: seed generation, 12-step ramps, status sets and series are kept. Fixed: it emitted CSS only, its floors were loose constants, glass sat inside the palette, and its cubehelix ramps used a grey-only lightness approximation that drifts off the curve at high chroma.
  - mobile-code `core/src/design/{registry,resolve,project,native-tokens,color}.ts`, `core/test/contrast-floors.ts`: the two projections from one resolved value and the role-pair floors are kept. Fixed: a 2,114-line registry keyed by theme name, 27 radius roles including product roles, and hand-set colours.
  - timetracking `ProjectDot.tsx` (safeHex): validating data colours is kept. Fixed: each app had its own ad hoc validation and tint maths.
- **Not included**: Display-P3 or `oklch()` output (no repository needs wide gamut, and sRGB hex keeps web and native identical). APCA (no suite uses it). A palette shift for increased contrast (only materials react; they fall back to solid).

### motion

- **What it is**: The pure motion kernel, plus the calibration measured on the iPhone. Renderers drive it through an injected FrameScheduler. Side effects (haptics, commits, springs) come back as return values. The root imports only result's import-free `./invariant`. Gesture geometry, including whether an edge arms, is passed in as plain numbers and booleans. `./layout` holds the neutral layout maths both renderers draw from: a sheet's frame, a swipe row's actions, a morph's stretch, content paint and hand-off, and the control lenses. Its closed sets (PRESS_KINDS, SWIPE_SIDES, MORPH_KINDS, HAPTIC_KINDS, SHEET_DETENTS, SWIPE_ACTION_SHAPES) are frozen at load.
- **Public surface** (all neutral; `./layout`, `./fixtures`, `./testing`, `./testing/frame-scheduler`, `./testing/haptics`):
```ts
export type SpringParams = readonly [response: number, damping: number];
export interface SpringState { readonly x: number; readonly v: number }            // value and units/s
export function stepSpring(s: SpringState, target: number, p: SpringParams, dtMs: number): SpringState;
export function isSettled(s: SpringState, target: number, eps?: number): boolean;  // |x − target| ≤ eps, |v| ≤ 100·eps
export const SETTLE_EPS = 0.01;                                                   // isSettled's and runSpring's default eps
export function springEasing(p: SpringParams, samples?: number): { easing: string; durationMs: number }; // CSS linear()
export function rubberBand(overshoot: number, dimension: number, stiffness?: number): number;
export function projectRest(position: number, velocity: number, tau?: number): number;
export function createVelocityTracker(windowMs?: number): VelocityTracker;     // add(x, y, tMs), reset(), velocity(tMs): { x, y } in px/s
export interface DetentInput { position: number; velocity: number; detents: readonly number[]; dismissAt: number;
  dismissible: boolean; onePerFlick?: boolean }                                 // positions grow toward dismissal
export function detentOnRelease(i: DetentInput): { readonly to: number } | { readonly to: "dismiss" };
export function sheetDrag(i: { start: number; delta: number; detents: readonly number[]; dimension: number }): number;
export function sheetSettleSpring(from: number, to: number | "dismiss" | "minimize"): SpringParams; // sheetUp, sheetBack, sheetDismiss or sheetMinimize; another string throws
export function peekPresentation(phone: boolean, contentHeight: number, viewportHeight: number): "popover" | "sheet"; // sheet past PEEK_SHEET_FRAC
export const SWIPE_SIDES = ["lead", "trail"] as const; export type SwipeSide = (typeof SWIPE_SIDES)[number];   // frozen
export type SwipePhase = "idle" | "undecided" | "tracking" | "armed" | "open" | "settling" | "committed";
export type SwipeEvent = { kind: "down"; x; y } | { kind: "move"; x; y; shown } | { kind: "up"; vx; shown }
  | { kind: "cancel" } | { kind: "close" } | { kind: "settled" } | { kind: "reset" };   // shown: the row's drawn offset
export type SwipeEffect = { kind: "claim" } | { kind: "follow"; to; spring } | { kind: "settle"; to; spring; velocity }
  | { kind: "haptic"; haptic: HapticKind } | { kind: "commit"; side: SwipeSide };    // springs as SpringParams values
export interface SwipeGeometry { width: number; lead?: { rest: number; edge: boolean }; trail?: { rest: number; edge: boolean } }
  // until width is measured (0, negative or not finite) no edge arms or commits; the row tracks and opens
export const SWIPE_IDLE: SwipeState;
export function swipeStep(s: SwipeState, e: SwipeEvent, g: SwipeGeometry): { state: SwipeState; effects: readonly SwipeEffect[] };
export const PRESS_KINDS = ["control", "row", "lens"] as const; export type PressKind = (typeof PRESS_KINDS)[number];
export function pressFrame(kind: PressKind, size: { w: number; h: number }, heldMs: number): { scale: number; highlight: number };
export function bloomReach(w: number, h: number, x: number, y: number): number;  // a row's press bloom: farthest corner × BLOOM.reachPad
export interface Rect { x: number; y: number; w: number; h: number; r?: number }
export function morphPlan(from: Rect, to: Rect, dir: "open" | "close", kind?: MorphKind): MorphPlan; // kind defaults to "menu"
export function morphBox(plan: Pick<MorphPlan, "anchor">, c: MorphChannels): Required<Rect>; // anchor kept, radius concentric
export function retargetAnchor(box: Rect, v: MorphVelocity, from: readonly [fx, fy], to: readonly [fx, fy]): { ax; ay; vax; vay };
  // a morph retargeted mid-flight: the box does not jump and every edge keeps its speed
export * as calibration from "./calibration"; // SWIPE_ARM 0.62, GESTURE_SLOP 10, SWIPE_FLING_V 1000, SHEET_FLING_V 800,
  // LONG_PRESS_MS 370, LONG_PRESS_CLICK_EAT_MS 450, JUST_DRAGGED_MS 60, WHEEL_SETTLE_MS 140, PEEK_SHEET_FRAC 1/3,
  // MORPH_HANDOFF 0.3 and the other thresholds; SPRINGS (with the bloom's and a tile column's); the tables PRESS, BLOOM,
  // MORPH_KINDS and MORPHS (open and close tuned separately), SHEET_FRAME, SWIPE_ACTIONS, STRETCH, SEGMENT_LENS,
  // SWITCH_LENS and CHIP_SELECT. Each value is labelled measured or tuned: BASIS, SPRING_BASIS and TABLE_BASIS, each total
export interface FrameScheduler { now(): number; request(cb: (tMs: number) => void): () => void }
export const HAPTIC_KINDS = ["arm", "commit", "longPress", "selection"] as const; export type HapticKind = (typeof HAPTIC_KINDS)[number];
export interface Haptics { play(kind: HapticKind): void }
export function runSpring(scheduler: FrameScheduler, apply: (x: number) => void, x0: number): SpringRunner; // to, jump, stop
  // apply may call to, jump or stop: one frame chain at most, and an onRest stays with its own target;
  // x0 is not applied: the first apply comes on the first frame after a to, or from a jump
// ./layout     SHEET_DETENTS = ["medium", "large"] as const, type SheetDetent; SWIPE_ACTION_SHAPES = ["circle", "capsule", "pad"] as const,
//              type SwipeActionShape; floatGap, largeTop, mediumTop, detentTop(detent, vp), detentFrame(y, tops, vp): SheetFrame, scrimFor;
//              swipeActionSize(height, shape?), swipeRest, swipeActionLayout, swipeBlockRest, swipeBlockLayout;
//              stretchTarget(speed), stretchMatrix(dx, dy, s), contentPaint(v, tuning), morphHandoffOpacity(box, source, landed);
//              segmentFrame, switchStretch, chipSelectFrame. Their tables are in calibration.
// ./fixtures   golden traces as plain JSON data, KERNEL, kernelCoverage, and kernelContract: Contract<KernelFunctions> (coverage both ways)
// ./testing    frameSchedulerContract: Contract<FrameSchedulerSubject>, liveFrames(scheduler), hapticsContract,
//              describeFrameSchedulerConformance(make, api), describeHapticsConformance(make, api)
//              FrameSchedulerSubject = { scheduler; nextFrame(): Promise<void> }: a fake advances, liveFrames waits
// ./testing/frame-scheduler  fakeScheduler({ now? }): FrameScheduler & { advance(ms, frameMs?): void }
//                            frames on a frameMs grid, part frames carried over; a cancel reaches the running frame
// ./testing/haptics          recordingHaptics(): Haptics & { readonly played: readonly HapticKind[] }
```
- **Depends on**: result (InvariantError, from the import-free `./invariant`, the root's only import). contract-kit, an optional peer, is used only by `./fixtures` and `./testing`.
- **Injected seams**: FrameScheduler, seam id `frame-scheduler` (rAF on the web, platform frame callbacks in native hosts). Haptics, seam id `haptics` (navigator.vibrate on the web, platform feedback in native hosts). The manifest lists both under `keel.seams`, and each contract carries its id.
- **Errors**: a value outside a closed set (a swipe event kind, a morph kind or direction, a press kind, a sheet detent, a swipe-action shape or a `sheetSettleSpring` target string other than "dismiss" and "minimize", from an untyped caller, a bug) throws `InvariantError` from result's `./invariant`, the root's only import, naming it. A non-finite number throws `InvariantError` the same way wherever the kernel would carry it forward into later state or effects: a swipe event's x, y, shown or vx, `sheetSettleSpring`'s from and numeric to, a velocity sample, and `runSpring`'s x0, target, velocity, jump, response, damping and eps; `runSpring.to` also refuses a response or eps that is not above 0 and a negative damping. A row width that is not finite is not an error: it counts as unmeasured.
- **Conformance kit**: `kernelContract` replays every golden trace of the root and `./layout` (swipe commit, rest, fling, disarm, a confirm edge that never arms, every binding swipe threshold at its boundary, a row not yet measured, detent releases and settle springs, spring samples, rubber band, morph plans, boxes and retargets, sheet frames, swipe action layouts, stretch, content paint, hand-off and the lenses). It fails on a fixture with no function and on a function with no fixture. The seam contracts cover cancel-before-fire, a cancel by an earlier callback of the same frame, monotonic frame timestamps and play-never-throws.
- **Lineage**:
  - mobile-code `core/src/motion/{constants,spring,physics,velocity,detents,swipe,press,morph,lens}.ts`, `core/fixtures/motion`, `core/test/fixtures.test.ts`: the whole kernel, its calibration, the layout maths, two-way fixture coverage and its golden values, (response, damping) springs and separate open and close morph tuning are kept. Fixed: swipe.ts and primitives.ts imported each other in a cycle, component-named springs sat in kernel types (a released sheet's spring now comes back as parameters), a row width that was never measured was caught only by a schema, and web helpers sat in the kernel (they move to ui-web).
- **Not included**: per-theme gesture motion and per-call threshold overrides (measured thresholds are binding). Animation drivers (renderers own them). zod, and helpers for reduced motion (that is renderer code). Haptic vibration durations stay in the web renderer: they feed navigator.vibrate, while native haptics take kinds, so they are not shared.

### icons

- **What it is**: Glyphs as path data on a 24-unit grid, with a closed generic base set. `defineIcons` lets a project close its own set on top of the base set. `iconDrawing` owns how a glyph becomes SVG attributes; the web draws inline SVG, and `iconSvg` writes it as a string for images, emails, server-rendered pages and snapshots. A theme sets only the stroke.
- **Public surface** (`.`, `./lucide` and `./testing` neutral; `./lucide` takes an optional lucide peer):
```ts
// fill "current" marks a shape filled instead of stroked; iconDrawing owns how each shape is drawn.
export type IconShape = { readonly d: string; readonly fill?: "none" | "current" }
  | { readonly circle: readonly [cx: number, cy: number, r: number]; readonly fill?: "none" | "current" };
export interface IconGlyph { readonly grid: 24; readonly shapes: readonly IconShape[] }
export const BASE_ICON_IDS = ["add","archive","arrow-down","arrow-left","arrow-right","arrow-up","attach","calendar","check","check-circle",
  "chevron-down","chevron-left","chevron-right","chevron-up","clock","close","copy","delete","download","edit","error",
  "filter","home","info","link","lock","menu","more","pin","unpin","refresh","search","send","settings","share","sort",
  "star","stop","upload","user","warning","mic","image","external","undo","redo","cut","paste","comment"] as const;
export type BaseIconId = (typeof BASE_ICON_IDS)[number];
export const BASE_ICONS: Readonly<Record<BaseIconId, IconGlyph>>;
export interface IconSet<Id extends string> { readonly ids: readonly Id[]; readonly glyphs: Readonly<Record<Id, IconGlyph>> }
export function defineIcons<const T extends Record<string, IconGlyph>>(extra: T & { readonly [K in keyof T as K extends number | `${number}` ? K : never]: never }): IconSet<BaseIconId | (keyof T & string)>;
// base ids first, then the extra ids in written order; an extra glyph under a base id redraws it in the base id's place.
// An id that reads as a number is a type error: JavaScript lists such keys first, so their written order is lost.
export const ICON_STROKES = { light: 1.5, regular: 1.75, bold: 2.25 } as const; export type IconStroke = keyof typeof ICON_STROKES;
export type IconSvgAttribute = readonly [name: string, value: string];   // SVG's own attribute names
export interface IconSvgElement { readonly tag: "path" | "circle"; readonly attributes: readonly IconSvgAttribute[] }
export interface IconDrawing { readonly attributes: readonly IconSvgAttribute[]; readonly elements: readonly IconSvgElement[] }
export interface IconPaint { readonly stroke: IconStroke; readonly color?: string }   // color defaults to "currentColor"
export function iconDrawing(glyph: IconGlyph, paint: IconPaint): IconDrawing;
// root: viewBox "0 0 24 24", fill none, stroke colour, stroke-width of the weight, round caps and joins;
// a "current" shape: fill colour, stroke none. Throws RangeError on a malformed glyph.
export interface IconSvgOptions extends IconPaint { readonly size?: number | string; readonly title?: string;
  readonly className?: string; readonly xmlns?: boolean }   // size 24, decorative, xmlns written by default
export function iconSvg(glyph: IconGlyph, options: IconSvgOptions): string;
// ./lucide
export function fromLucide(node: readonly (readonly [tag: string, attrs: Readonly<Record<string, string | number | undefined>>])[]): IconGlyph;
// rect, line, ellipse, polyline and polygon become paths; any other element or fill, or a size that is not positive, throws InvariantError.
// lucide strokes filled children too: a filled circle grows by half its stroke width (2 by default) to keep its drawn size;
// a filled child with stroke "none" keeps its outline; any other filled, stroked shape throws InvariantError.
// ./testing
export const iconSetContract: Contract<IconSet<string>>; export function describeIconSetConformance(make, api, o?): void;
```
- **Depends on**: no keel package at the root. contract-kit is an optional peer, used only by `./testing`; result (InvariantError) is an optional peer, used only by `./lucide`. lucide is an optional peer, used only by `./lucide`, and is never imported: callers pass its nodes.
- **Injected seams**: the project's extra glyphs, passed through defineIcons.
- **Conformance kit**: `iconSetContract` (id `icon-set`): every id is listed once and has a glyph of its own, every glyph is on the grid with at least one shape, every path parses under SVG's grammar and draws something (a lone moveto draws nothing) and stays inside the grid (exact curve and arc extremes), and no two ids share identical shapes. Inside the grid bounds a shape's geometry, not its stroke, whose weight the theme picks later; the base set alone keeps 1.5 units clear of the edge, checked by the package's own tests, and a project set is not held to that. Malformed glyphs from untyped code are reported by id, never thrown. The cases check everything `iconDrawing` checks, so a set that passes renders at every weight, and the contract has no separate rendering case. The renderers' Icon cases render every glyph and check aria-hidden.
- **Drawing as SVG**: `iconDrawing` is the one owner of the drawing rule. It returns the root `<svg>` attributes and one element per shape, named as SVG names them; ui-web maps the names to its props (`stroke-width` to `strokeWidth`), adds size and aria-hidden, and leaves the drawing attributes unchanged. The stroke and fill sit on the root, so a shape carries only its geometry and, when filled, its fill. `iconSvg` builds on it for places without a renderer:
  - The stroke weight is required, as an `IconStroke`: the theme picks the weight and the helper has no theme to default from. A closed weight also keeps the base set's 1.5-unit clearance valid.
  - Size is a positive number of pixels or a length (`px`, `em`, `rem`, `%`, `pt`) written to width and height; default 24, so a file or an email has a definite size.
  - `color` replaces `currentColor` where nothing is inherited: a hex colour, a keyword, or a colour function (`rgb`, `hsl`, `hwb`, `lab`, `lch`, `oklab`, `oklch`, `color`). For SVG inline in a page it may also be a tokens variable, `var(--name)`, with an optional fallback that passes the same check, so the CSS variables tokens projects can colour an icon; it resolves only where the page's CSS defines it. Every form is validated against a closed grammar, so no value can leave the attribute.
  - Decorative by default (`aria-hidden="true"`). A `title` gives `role="img"`, `aria-label` and a first-child `<title>`, so the name holds inline and in a standalone file. An empty title throws.
  - `xmlns` is written unless `xmlns: false`: leaving it out breaks a file or a data URL silently, while writing it inline costs only bytes.
  - `className` is the only free attribute, so a caller cannot add a second drawing rule. It and the title are escaped (`&`, `<`, `>`, `"`); a character XML does not allow throws.
  - Deterministic for snapshots: a fixed attribute order (xmlns, width, height, the drawing, class, accessibility), numbers in their shortest round-trip form without negative zero, path data written as given after it parses.
  - A malformed glyph is a bug and is refused, never drawn: a missing glyph (what a misspelt id gives untyped code), a grid other than 24 (the type's grid, so the `viewBox` is always `0 0 24 24`), no shapes (an empty `<svg>` hides the mistake), a number that is not finite, a radius that is not positive, path data that does not parse, an unknown fill. The icon-set contract rejects the same glyphs.
  - Every misuse, glyph or option, throws one `RangeError` in plain words that names the argument or option, what it must be and the value it got. The root imports nothing, so it does not use result's InvariantError.
- **Lineage**:
  - mobile-code `core/src/design/primitives.ts` ICON_IDS, `web/src/ui/Icon.tsx` PATHS: the closed enum and the rules "a skin never swaps the set" and "decorative icons are aria-hidden" are kept. Fixed: product words in the ids, and paths that lived in a DOM file.
- **Not included**: per-theme icon sets.

### ui-contracts

- **What it is**: The single owner of every primitive's contract: ids, closed variants, sizes and states, roles, events, capabilities and tiers, the neutral props type per primitive, the recipe table with its change log, the form and pointer axes, the project registry shape, the headless reducers, the composer's Return table, the UI runtime seams and the renderer-harness types every renderer publishes against. Neither renderer declares props of its own. Words shown by primitives are `Label`s from copy, and time comes from base. Theme, ui-conformance and ui-web consume these contracts. ShellFrame carries shell layout across adapters without adding a primitive id or a theme recipe.
- **Public surface** (all neutral; `./catalogue`, `./specimens`, `./testing`, `./testing/<seam>`, and `./testing/harness`, which holds types only):
```ts
import type { Label, DataLabel, Formatter, TimeStyle } from "copy"; import type { Cancel, Clock } from "base";
// ids and axes
export const PRIMITIVE_IDS = ["text","icon","stack","inline","grid","inset","page","divider","press","button","link","field",
  "form","switch","checkbox","segmented","chip","search","list","row","section","card","key-value","stat","notice","live-region",
  "empty-state","progress","badge","tag","status-mark","swatch","avatar","image","sheet","menu","popover","peek","drawer","bar",
  "toolbar","message","composer","decision","code","virtual-list","document-frame","table","tabs","key","sash","file-drop"] as const; // persisted
export function isPrimitiveId(value: unknown): value is PrimitiveId;
export const CONTENT_IDS = ["markdown", "terminal", "editor"] as const;  // lazy content modules, outside recipes
export const FORMS = ["phone", "desktop"] as const; export type Form = (typeof FORMS)[number];
export const POINTER_KINDS = ["coarse", "fine"] as const; export type PointerKind = (typeof POINTER_KINDS)[number];
export const HIT_MIN = { coarse: 44, fine: 24 } as const;                 // px
export const ARIA_ROLES = [/* closed: "alert" … "treeitem", "none" among them */] as const;   // AriaRole
export const CAPABILITIES = ["press","swipe","peek","morph","tree","anchor"] as const;          // Capability
export const TIERS = [0, 1, 2, 3] as const;   // Tier. 0 text, layout, static display; 1 controls, lists, rows, notices;
                                              // 2 overlays and conversation; 3 desktop and content-heavy
export const REGISTRY_AXES = ["rowKinds", "states", "speakers"] as const;                      // RegistryAxis
// contracts
export interface ContractData { summary: string; roles: readonly AriaRole[];   // the first role is the default
  axis: string | null; variants: readonly string[]; registry: RegistryAxis | null;
  sizes: readonly string[]; states: readonly string[]; events: readonly string[];
  capabilities: readonly Capability[]; tier: Tier }
export const CONTRACTS = {/* the contract table below */} as const;   // checked: CONTRACTS satisfies { [P in PrimitiveId]: ContractData }
export type Variant<P> = …; export type Size<P> = …; export type State<P> = …;   // closed literal unions read from CONTRACTS
export type PrimitiveEvent<P> = …; export type Role<P> = …;
export const EVENT_PROPS: { readonly [P in PrimitiveId]?: { readonly [E in PrimitiveEvent<P>]?: string } };   // section, empty-state and notice action: action.onPress; notice timeout: onDismiss
export function eventProp<P extends PrimitiveId>(id: P, event: PrimitiveEvent<P>): string;   // on + the event in PascalCase unless EVENT_PROPS routes it; InvariantError outside CONTRACTS
export type AnchorablePrimitive = …;   // the "anchor" capability, which exactly the primitives with the "highlight" state have
// recipes
export const RECIPE_VALUES = {/* primitive -> param -> closed values: the recipe column of the table below */} as const;
export type RecipeParams = { [P in PrimitiveId]: { [K in keyof RECIPE_VALUES[P]]: RECIPE_VALUES[P][K][number] } };
export type RecipeParam<P> = …; export type RecipeShape<P> = …;   // param names; one z.ZodEnum per param
export const RECIPE_SCHEMAS: { [P in PrimitiveId]: z.ZodObject<RecipeShape<P>, z.core.$strict> };  // built from RECIPE_VALUES
export const RECIPE_PRESETS: { readonly rounded: RecipeParams; readonly ledger: RecipeParams };
export type RecipeChange =
  | { since: string; primitive: string; param: string; kind: "added"; value: string }
  | { since: string; primitive: string; param: string; kind: "retired"; value: string; replacement: string }
  | { since: string; primitive: string; kind: "param-retired"; param: string; replacement: string | null }   // null: dropped
  | { since: string; kind: "primitive-retired"; primitive: string; replacement: string | null };             // null: dropped
export const RECIPE_CHANGES: readonly RecipeChange[];   // oldest first; since: the ui-contracts version (semver); empty until published
export type RecipeValueTable = Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
export interface RecipeLog { changes: readonly RecipeChange[]; values: RecipeValueTable }   // default: RECIPE_CHANGES over RECIPE_VALUES
export function recipeReplacement(id: string, param: string, value: string, log?: RecipeLog): string | undefined;
export function recipeParamReplacement(id: string, param: string, log?: RecipeLog): string | null | undefined;
export function recipePrimitiveReplacement(id: string, log?: RecipeLog): string | null | undefined;
export function isRecipeValue(id: string, param: string, value: string): boolean;
export const RESERVED_RECIPE_PARAMS = ["theme","mode","form","pointer","state","variant","size","kind","role","tier","primitive","part"] as const;
export function recipeAttributes<P extends PrimitiveId>(id: P, p: RecipeParams[P]): Readonly<Record<`data-${string}`, string>>;
export function recipeAttributeName(param: string): `data-${string}`;   // selectedStyle -> data-selected-style
// registry: passed to createUi, never augmented globally
export const ACTION_COMMITS = ["remove","toggle","open","confirm","more"] as const;          // ActionCommit
export const ACTION_REVERSALS = ["undo","inverse","retained","none"] as const;              // ActionReversal
export const EDGE_REVERSALS = ["undo","inverse","retained"] as const;
export const ACTION_TONES: readonly (StatusTone | "accent")[];                              // ActionTone
export const CONSENT_WORDS = ["allow","always","deny","approve","reject"] as const;
export function isConsentKey(key: string): boolean;   // a consent word as a word of the key (split at camel case and at anything not a letter), in any case,
  // inflected, negated or prefixed (approved, denied, disallow, unapprove, reapprove, autoapprove), or consent and scope words (once, all,
  // never, session, forever) run together; "always" only in a key of consent and scope words; a consent word before "list" names a list
  // (allowList). Nouns such as approval, approvals and denial return false. Use consent: true for any consent action, even under a noun key.
  // A key that is not a string throws InvariantError.
export const STATE_ACTIVITIES = ["none","pulse","spin"] as const; export const SPEAKER_ALIGNS = ["start","end","center"] as const;
export interface RowAction<I extends string = string> { label: Label; inverseLabel?: Label; icon: I; inverseIcon?: I;
  tone: ActionTone; commit: ActionCommit; reversal: ActionReversal; consent?: true }
export interface RowKindSpec<A extends string = string> { leading: readonly A[]; trailing: readonly A[] }   // edge first
export interface StateEntry<I extends string = string> { word: Label; code: string; tone: StatusTone; glyph?: I; activity: StateActivity }
export interface SpeakerSpec<I extends string = string> { label: Label; glyph?: I; align: SpeakerAlign }
export interface UiRegistry<I extends string = string, A extends string = string, K extends string = string, S extends string = string> {
  icons: IconSet<I>; actions: Record<A, RowAction<I>>; rowKinds: Record<K, RowKindSpec<A>>;
  states: Record<string, Record<string, StateEntry<I>>>; speakers: Record<S, SpeakerSpec<I>> }
export type IconOf<R>; ActionOf<R>; RowKindOf<R>; SpeakerOf<R>; StateDomainOf<R>; StateValueOf<R, D>;
export type StateRef<R> = { domain: D; value: StateValueOf<R, D> } for each domain D;
export type ToggleOf<R>;   // the actions that commit "toggle"
export type CheckedRegistry<R> = [R] extends [RegistryShape<R>] ? R : RegistryShape<R>;   // icons from the set, row kinds naming declared actions, toggles with an inverseLabel; an error names the one bad field
export const MAX_ACTIONS_PER_SIDE = 3;
export function defineRegistry<const R extends UiRegistry>(r: CheckedRegistry<R>): R;   // violations throw InvariantError; returns the table frozen deeply, except the icon set; its literal types need no `as const`
export type KeyedRowAction<R> = RowAction<IconOf<R>> & { readonly key: ActionOf<R> };
export function rowActions<R>(r: R, kind: RowKindOf<R>): { leading: readonly KeyedRowAction<R>[]; trailing: readonly KeyedRowAction<R>[] };   // each with its key, for onAction
export function actionFace<I extends string>(action: RowAction<I>, on: boolean): { label: Label; icon: I };   // a toggle that is on shows its inverse label and icon
export function edgeArms(side: readonly Pick<RowAction, "commit">[]): boolean;   // motion's SwipeGeometry edge flag
export function rowMenuActions<R>(r: R, kind: RowKindOf<R>): readonly ActionOf<R>[];
// neutral props
export interface AnchorRef { readonly id: string /* branded, opaque */ }  export function anchorRef(id: string): AnchorRef;
export type EntityColor = { hex: Hex } | { series: number };
export function parseEntityColor(value: unknown): EntityColor | null;   // { hex }, { series }, a #rrggbb string or a series index
export type RowLead<R> = { type: "none" } | { type: "status"; state: StateRef<R> } | { type: "icon"; icon: IconOf<R> }
  | { type: "tile"; icon: IconOf<R>; tone: StatusTone | "accent" } | { type: "code"; code: Label }
  | { type: "avatar"; label: Label; color?: EntityColor; src?: string } | { type: "swatch"; color: EntityColor } | { type: "select"; on: boolean };
export type RowFact<R> = { type: "text"; text: Label } | { type: "time"; at: number }   // at: epoch ms
  | { type: "count"; count: number; label: (count: number) => Label }   // a copy message whose plural variable takes the count
  | { type: "code"; code: Label } | { type: "status"; state: StateRef<R> };
export type RowTrail<R> = { type: "none" } | { type: "chevron" } | { type: "fact"; fact: RowFact<R> } | { type: "badge"; count: number }
  | { type: "check" } | { type: "switch"; checked: boolean } | { type: "status"; state: StateRef<R> };
export const LAYOUT_ALIGNS, DELTA_TONES, PRESENCES, SHEET_INITIAL_FOCUSES, SHEET_PLACEMENTS, POPOVER_ALIGNS, MENU_PLACEMENTS, MENU_LAYOUTS, MENU_MORE, DECISION_ROLES,
  VIRTUAL_LIST_HOSTS, COLUMN_ALIGNS, SORT_DIRECTIONS, KEY_MODIFIERS;   // the props' own closed sets, each with its type
export interface PrimitiveProps<R extends UiRegistry = UiRegistry, N = unknown> { /* one entry per primitive, table below */ }
export type ComponentName<P extends string> = …;   // "key-value" -> KeyValue
export type PrimitiveComponents<R extends UiRegistry = UiRegistry, N = unknown> =
  { [P in PrimitiveId as ComponentName<P>]: (props: PrimitiveProps<R, N>[P]) => N } // VirtualList: <T>(p: VirtualListProps<T, N>) => N
export interface ShellFrameProps<N = unknown> {
  form: Form; nav?: N; header?: N; children: N; aside?: N; dock?: N;
  dockMode: "hidden" | "sheet" | "home" | "panel"; dockTitle: Label;
  dockWidth: number; mainMin?: number; divider?: ShellDivider; keyboardInset: number; onDismiss(): void
}
export interface PaneRange { min: number; max: number; initial: number }   // px
export const PANE_WIDTHS: Readonly<Record<"dock" | "page", PaneRange>>;   // 320 to 640 at 380, and 440 to 960 at 540: the range of a content that names none
export interface ShellDivider { min: number; max: number; label: Label; onResize(width: number): void; onReset?(): void }
// menus: what they offer, in one order for every renderer
export const MENU_SECTIONS = ["history","link","image","first","clipboard","rest","browser"] as const;   // or a name of the app's own
export const TEXT_SURFACES = ["field","search","composer","editor"] as const;
export type MenuSurface<S extends string = never> = TextSurface | S | (string & {});
export type MenuPolicy<S extends string = never> = (surface: MenuSurface<S>, commands: readonly MenuCommand[]) => readonly MenuCommand[] | "native";
export function orderMenu<T>(items: readonly T[]): T[];  export function menuGroups<T>(items: readonly T[]): T[][];
export function textMenuCommands(target: TextMenuTarget | null, effects: MenuEffects): readonly MenuCommand[];
export function linkMenuCommands(url: string, effects: MenuEffects): readonly MenuCommand[];   // imageMenuCommands likewise
export const uiCopy: CopyNamespace<"ui", …>;  export function uiWord(key: UiWord): MessageRef;   // the renderer's own words
// what lies over the page: the renderer registers it, app-shell owns the host
export const LAYER_KINDS = ["drawer","dock","sheet","popover","peek","menu","overlay"] as const;
export interface Layer { id: string; kind: LayerKind; rank?: number; sheetKind?: Variant<"sheet">; dismissible?: boolean; dismiss(): void }
export interface LayerHost { register(layer: Layer): Cancel; dismiss(): boolean }   // true when a layer took the press
// the composer's Return
export const SEND_KEYS = ["return", "mod-return"] as const;   // SendKey: ComposerProps.sendKey
export interface ReturnContext { composition: "idle"|"composing"; sendKey: SendKey; keyboard: "touch"|"hardware";
  modifier: "none"|"shift"|"alt"|"mod"; caret: "text"|"block" }   // block: a code block or a list
export const RETURN_ACTIONS, RETURN_COMPOSITIONS, RETURN_KEYBOARDS, RETURN_MODIFIERS, RETURN_CARETS;   // ReturnContext's closed sets
export const COMPOSER_RETURN: ReturnTable;   // composition -> send key -> keyboard -> modifier -> caret -> "send"|"newline"|"ignore", total
export function composerReturn(c: ReturnContext): "send" | "newline" | "ignore";   // unknown value -> InvariantError
export function returnModifier(e: { metaKey; ctrlKey; shiftKey; altKey }): ReturnModifier;   // mod (meta or ctrl), then shift, then alt
// headless reducers: (state, event) -> { state, effects }; none reads a clock; an unknown event type throws InvariantError
export const SHEET_RANK = { base: 0, confirm: 1 } as const;   // ranks, not sheet kinds
export function sheetRank(kind: Variant<"sheet">, rank?: number): number;
export interface RankedLayer { rank: number; seq: number }   // seq: opening order
export function compareSheetLayers(a: RankedLayer, b: RankedLayer): number;   // bottom to top; app-shell's layer reducer reuses it
export interface SheetLayer extends RankedLayer { id: string; kind: Variant<"sheet">; dismissible: boolean; source: AnchorRef | null }
export interface SheetLayerState { layers: readonly SheetLayer[]; next: number }   // SHEET_LAYERS_EMPTY
export type SheetLayerEvent = { type: "open"; id; kind; rank?; dismissible?; source? } | { type: "close"; id } | { type: "escape" }
  | { type: "scrim" } | { type: "request"; id };
export type SheetLayerEffect = { type: "dismiss"; id } | { type: "focus-source"; anchor: AnchorRef } | { type: "focus-layer"; id };
export function sheetLayerReducer(s: SheetLayerState, e: SheetLayerEvent): { state; effects: readonly SheetLayerEffect[] };
export function topSheet(s: SheetLayerState): SheetLayer | undefined; export function sheetScrimOwner(s: SheetLayerState): SheetLayer | undefined;
export interface OpenRowState { open: { id: string; side: SwipeSide } | null }   // OPEN_ROW_NONE
export type OpenRowEvent = { type: "open"; id; side: SwipeSide } | { type: "close"; id } | { type: "away" } | { type: "gone"; id };
export function openRowReducer(s: OpenRowState, e: OpenRowEvent): { state; effects: readonly { type: "close"; id: string }[] };
export const NOTICE_MS = { standard: 5000, action: 10000 } as const;
export interface NoticeState { shown: ShownNotice | null; timers: number }   // NOTICE_NONE
export const NOTICE_HOLDS = ["hover", "focus", "covered"] as const;   // NoticeHold
export const NOTICE_DISMISS_REASONS = ["evicted", "timeout", "person"] as const;   // NoticeDismissReason
export interface ShownNotice { id: string; ms: number | null; armed: boolean; holds: readonly NoticeHold[];
  deadline: number | null; timer: number | null; remaining: number | null }
export type NoticeEvent = { type: "show"; id; now; action?; ms?: number | null; armed? } | { type: "arm"; id; now }
  | { type: "hold"; id; hold: NoticeHold; on: boolean; now } | { type: "timeout"; id; timer: number }
  | { type: "dismiss"; id } | { type: "close"; id };   // dismiss: the person; close: the owner
export type NoticeEffect = { type: "timer"; id; ms: number; timer: number } | { type: "cancel-timer"; id }
  | { type: "dismiss"; id; reason: NoticeDismissReason };
export function noticeReducer(s: NoticeState, e: NoticeEvent): { state; effects: readonly NoticeEffect[] };
export const ROVING_ORIENTATIONS = ["horizontal", "vertical", "both"] as const;   // RovingOrientation
export function roving(o: { index: number; disabled: readonly boolean[]; key: string; orientation: RovingOrientation;
  wrap: boolean; dir?: "ltr"|"rtl" }): number | null;   // index -1: nothing focused yet; an index at or past the end (the list shrank under focus)
  // counts as just past the last item; a non-integer or an index below -1 throws
// a row's accessible name
export function rowAccessibleName(text: (l: Label) => string, f: Formatter, title: Label, state?: StateEntry, facts?: readonly Label[]): string;
export function rowNameParts<R>(f: Formatter, r: R, row: { lead?; facts?; trail? }, timeStyle?: TimeStyle): { state?: StateEntry; facts: readonly Label[] };
  // timeStyle defaults to "relative"; a fact that cannot be worded is left out
export function stateEntry<R>(r: R, ref: StateRef<R>): StateEntry | undefined;
// seams
export interface Preferences { scheme: Mode; reducedMotion: boolean; reducedTransparency: boolean; increasedContrast: boolean; pointer: PointerKind }
export interface PreferenceSource { get(): Preferences; subscribe(cb: (p: Preferences) => void): Cancel }   // never calls back at once
export interface ThemeChoice { readonly theme: string; readonly mode: Mode | "system" }
export interface PreferenceStore { load(): Promise<ThemeChoice | null>; save(c: ThemeChoice): Promise<void> }   // neither rejects; back-to-back saves end on the last
export const themeChoiceSchema: z.ZodType<ThemeChoice>;   // a non-empty theme and a mode of MODES or "system"
export interface Insets { top: number; right: number; bottom: number; left: number }
export interface Viewport { height: number; keyboard: number; safe: Insets; corner: number }
export interface ViewportSource { subscribe(cb: (v: Viewport) => void): Cancel }   // calls back at once, then on change
export interface MaterialHandle { readonly id: string; apply(m: Material): void }   // id unique among a host's live registrations
export interface MaterialHost { register(h: MaterialHandle, m: Material, priority: number): Cancel }   // applies at once, never richer; past its frost budget
  // it may grant either plainer material (the fake grants hairline)
export interface FontSource { load(faces: readonly FontFace[]): Promise<void>; links?(faces: readonly FontFace[]): readonly string[] }
export interface ScrollMemory { get(key: string): number | undefined; set(key: string, offset: number): void }
export interface Highlighter { highlight(a: AnchorRef, ms: number): void; scrollTo(a: AnchorRef): void }
export const SCROLL_MEMORY_LIMIT = 500; export function memoryScrollMemory(o?: { limit?: number }): ScrollMemory;
  // a renderer's default; keeps the most recently used keys
// ./specimens
export interface SpecimenSlot { slot: string; label: DataLabel }   // the node type N of the specimens
export const SAMPLE_REGISTRY; export type SampleRegistry; export type SampleProps = PrimitiveProps<SampleRegistry, SpecimenSlot>;
export interface Specimen<P> { id: P; name: string; variant: string | null; size: string | null; state: State<P>;
  drive: "props" | "harness"; how: string | null; props: SampleProps[P] }   // name: id/variant:state, id:state or id@size; how: HARNESS_STEPS' step
export const HARNESS_STEPS: Readonly<Record<string, string>>; export function harnessStep(id: PrimitiveId, state: string): string | null;
export const SPECIMEN_NOW = 1_767_225_600_000;   // the instant every specimen time is written at
export const SPECIMENS: readonly AnySpecimen[];
export function axisValues(id: PrimitiveId): readonly string[]; export function baseState(id: PrimitiveId): string;
export function forbiddenPairs(id: PrimitiveId): readonly string[];
// ./catalogue
export interface CatalogueJson { format: 2; glossary; capabilities; forms; pointerKinds; hitMin; content; types: Record<string, CatalogueType>;
  registry: { doc; type; rules }; primitives: readonly CatalogueEntry[] }
export interface CatalogueEntry { id; component; summary; tier; roles; axis; variants; registry; sizes; states;
  events: readonly CatalogueEvent[] /* { name; prop } */; capabilities;
  recipe: readonly { param; values; presets: Record<"rounded"|"ledger", string> }[];
  props: readonly CatalogueProp[];   // with members, the props every member shares
  members: readonly { values: readonly string[]; props: readonly CatalogueProp[] }[];   // props that depend on the axis value (a field's kind); empty otherwise
  examples: readonly string[] }   // CatalogueProp { name; type; optional; doc }; type texts are TypeScript, string literals quoted
export function catalogue(): CatalogueJson;
// ./testing/harness (types only; fake types from motion/testing, base/testing/clock and ./testing/<seam>)
export interface AccessibleNode { role: string | null; name: string; states: readonly string[]; actions: readonly string[]; children: readonly AccessibleNode[] }
export interface PointerSample { t: number; x: number; y: number; type: "down" | "move" | "up" | "cancel" }  export type PointerTrace = readonly PointerSample[];
export interface RenderedSpecimen {
  drive(state: string): Promise<void>;
  drift?(operation: "prepend" | "append" | "repin" | "resize" | "resize-away"): Promise<number>;
  a11y(): AccessibleNode; attributes(part?: string): Readonly<Record<string, string>>;
  box(part?: string): { w: number; h: number }; press(part?: string): Promise<void>; key(k: string): Promise<void>;
  pointer(t: PointerTrace, part?: string): Promise<void>; outside(): Promise<void>; focused(): string | null;
  events(): readonly { name: string; payload?: unknown }[]; unmount(): void }
export interface HarnessContext { themeId: string; mode: Mode; form: Form; pointer: PointerKind;
  scheduler: FakeScheduler; viewport: FakeViewport; prefs: FakePreferenceSource;
  haptics: RecordingHaptics; clock: FakeClock; formatter: Formatter;
  materials: FakeMaterialHost; scrollMemory: ScrollMemory }
export interface RendererHarness<R extends UiRegistry> { readonly platform: "web" | "native";
  render<P extends PrimitiveId>(id: P, props: PrimitiveProps<R>[P], ctx: HarnessContext): Promise<RenderedSpecimen>;
  renderStack(layers: readonly SheetProps[], ctx: HarnessContext): Promise<RenderedSpecimen> }
```
  N is the renderer's node type (ReactNode in ui-web), so ui-contracts imports no UI library; callbacks are plain functions. Every word a primitive shows is a Label, and the only bare strings in props are addresses, values and keys (href, src, value, query, scope, restoreKey, language), which a type test pins. A registry-driven axis (a row's kind, a status mark's domain, a message's speaker) has no variants in CONTRACTS: its values are the registry's keys, typed through `PrimitiveProps<R>`. CONTRACTS and RECIPE_VALUES are plain `as const` literals with totality checked in a separate `satisfies` statement, because isolatedDeclarations refuses `as const satisfies` on an exported constant. The recipe values are one literal table from which RecipeParams, RECIPE_SCHEMAS and `recipeAttributes` are derived; values other packages own are imported, never copied (press kinds, swipe action shapes and sheet detents from motion; text and shape roles from tokens). Every exported table is frozen at load; the lists other packages own stay those packages' objects. RECIPE_SCHEMAS is frozen as a table; its zod schemas are not, because zod caches on them. A recipe param never repeats a fact the theme owns elsewhere (icon stroke, surface materials, label case, fact face, the state word or code column, a state's activity), and never takes a reserved name, a state name of its primitive or its primitive's axis name. `recipeAttributes` refuses an unknown, missing or out-of-set param with InvariantError and never writes it. `recipeReplacement` returns undefined for a current value, also one added back after a retirement, follows later retirements in log order, and throws InvariantError on a log that loops or ends at a value neither current nor retired. A log entry of an unknown kind, or missing a field its kind takes, throws InvariantError naming the entry and its shape. `defineRegistry` refuses, with InvariantError: an edge action that is not reversible, reversal "none" not behind commit "confirm", more than three actions per side, a consent action on a row kind (marked `consent`, or with a key that reads as consent), a toggle without an inverseLabel, duplicate state codes within a domain, a row kind naming an unknown action or one action twice, an icon outside the set, and from untyped callers an unknown commit, reversal, tone, activity or align and a missing, bare-string or empty label, word or code, and a DataLabel with no letter or digit in it. Labels are checked with copy's `isLabel`, and must hold words: an empty or blank DataLabel, a MessageRef with an empty ns or key, and a label that is both shapes are refused. The registry it returns is frozen, so it cannot be changed past these rules. Registry, recipe and state lookups read own keys only, so a key from data such as "toString" finds nothing.

  **Contract table.** Rows marked ported come from the lineage; rows marked drafted have no source in it and are settled before publication, as is the field kind "tags". Recipe params list their values, then the presets (rounded; ledger).

  | Primitive | Source | Tier | Roles (first is default) | Variant axis | Sizes | States | Events | Capabilities | Recipe params (rounded; ledger) |
  |---|---|---|---|---|---|---|---|---|---|
  | text | drafted | 0 | none, heading | role: caption, footnote, label, body, callout, headline, title3, title2, title1, display, mono | – | rest | – | – | – |
  | icon | ported | 0 | img, none | – | sm, md, lg | rest | – | – | – |
  | stack | drafted | 0 | none | – | – | rest | – | – | – |
  | inline | drafted | 0 | none | – | – | rest | – | – | – |
  | grid | drafted | 0 | none | – | – | rest | – | – | – |
  | inset | drafted | 0 | none | – | – | rest | – | – | – |
  | page | drafted | 0 | main | – | – | rest | – | – | – |
  | divider | drafted | 0 | separator, none | orientation: horizontal, vertical | – | rest | – | – | – |
  | press | ported | 1 | – | kind: control, row, lens | – | rest, pressed, held | press, long-press, cancel | press | – |
  | button | ported | 1 | button | variant: primary, secondary, quiet, danger, danger-solid, link, tinted | sm, md, lg | rest, pressed, busy, disabled, highlight | press, menu | press, morph, anchor | shape: capsule, rounded (capsule; rounded) |
  | link | ported | 1 | link | target: internal, external | – | rest, pressed, highlight | press, peek | press, peek, anchor | – |
  | field | ported | 1 | textbox, combobox | kind: text, multiline, select, tags | sm, md, lg | rest, focused, filled, error, disabled, readonly, highlight | input, change, submit | anchor | fill: filled, outline (filled; filled) |
  | form | drafted | 1 | form | – | – | rest, busy | submit | – | – |
  | switch | ported | 1 | switch | – | – | off, on, busy, disabled | change | press | width: wide, compact (wide; compact). onColor: accent, success, ink (accent; accent) |
  | checkbox | drafted | 1 | checkbox | – | – | off, on, mixed, disabled | change | press | – |
  | segmented | ported | 1 | tablist, tab | – | xs, sm, md | rest, selected, disabled | change | press, morph | thumb: raised, flat, underline (raised; flat) |
  | chip | ported | 1 | button, option | kind: filter, input, choice, lens, status | sm, md | rest, pressed, selected, disabled, highlight | toggle, remove, open | press, peek, morph, anchor | shape: pill, rounded, square (pill; square). selectedStyle: fill, outline, ink (fill; ink) |
  | search | ported | 1 | searchbox | – | – | rest, open, querying, empty | query, scope, close | morph | shape: pill, rounded, square (pill; rounded) |
  | list | drafted | 1 | list, listbox, tree | – | – | rest | – | – | – |
  | row | ported | 1 | listitem, row, treeitem, option | kind: registry rowKinds | sm, md, lg | rest, pressed, held, selected, current, unseen, disabled, loading, open, armed, leaving, highlight | open, action, peek, expand, swipe-open, swipe-close | press, swipe, peek, tree, anchor | action: circle, capsule, pad (circle; pad). lift: inline, control, field, row, card, surface, pill (row; row). separator: text, gutter, none (text; gutter) |
  | section | ported | 1 | group, heading | variant: grouped, plain | – | rest, sticky, collapsed, highlight | action, toggle | anchor | group: inset, bleed (inset; bleed) |
  | card | ported | 1 | group, article | variant: plain, attention | – | rest, folded, open, highlight | toggle | anchor | ground: border, fill (fill; border) |
  | key-value | drafted | 0 | group, list | – | – | rest, highlight | – | anchor | – |
  | stat | ported | 0 | group | – | – | rest, highlight | – | anchor | – |
  | notice | ported | 1 | status, alert | placement: toast, inline, banner, page | – | entering, rest, leaving | action, dismiss, timeout | – | style: strip, capsule (capsule; strip) |
  | live-region | ported | 0 | status, alert | live: status, alert | – | rest | – | – | – |
  | empty-state | ported | 1 | status | kind: empty, loading, error | – | rest | action | – | – |
  | progress | drafted | 0 | progressbar | – | – | determinate, indeterminate | – | – | – |
  | badge | ported | 0 | status | tone: attention, neutral | sm, md | rest | – | – | shape: dot, pill, square (pill; square) |
  | tag | ported | 0 | none | kind: fact, code | – | rest | – | – | radius: inline, control, field, row, card, surface, pill (pill; inline) |
  | status-mark | ported | 0 | img | domain: registry states | sm, md, lg | static, busy | – | – | glyph: icon, code, mark (icon; code). word: caption, badge (caption; badge) |
  | swatch | drafted | 0 | img, none | – | sm, md | rest | – | – | – |
  | avatar | ported | 0 | img | kind: person, device | sm, md, lg | rest, online, offline | – | – | shape: circle, rounded, square (circle; rounded) |
  | image | drafted | 0 | img, none | – | – | loading, rest, error | – | – | – |
  | sheet | ported | 2 | dialog, alertdialog | kind: modal, standalone, confirm | fit, medium, large | rest, dragging, settling, minimized, dismissing | dismiss, detent, minimize-change | morph | – |
  | menu | ported | 2 | menu, menuitem, menuitemcheckbox, menuitemradio, button | – | – | rest | target, point, select, dismiss | – | – |
  | popover | ported | 2 | dialog | placement: below, above, beside, dock | – | closed, open | dismiss | morph | – |
  | peek | ported | 2 | menu, menuitem, menuitemcheckbox, dialog, group | variant: menu, preview | – | closed, open, sheeted | select, dismiss | morph | – |
  | drawer | drafted | 2 | dialog, navigation | edge: start, end | – | closed, open, dragging | dismiss | – | – |
  | bar | ported | 1 | banner, toolbar | edge: top, bottom | – | rest, minimized | – | – | – |
  | toolbar | drafted | 1 | toolbar | – | – | rest | – | – | – |
  | message | ported | 2 | article | speaker: registry speakers | – | rest, streaming, highlight | – | anchor | bubble: bubble, quote, gutter-label (bubble; gutter-label) |
  | composer | ported | 2 | group, textbox | – | – | idle, typing, working, deciding, offline | change, send, queue, stop, attach | – | send: circle, square, text (circle; square) |
  | decision | ported | 2 | group, alert | variant: approval, question | – | pending, answering, answered, offline, highlight | decide | anchor | frame: attention, border (border; border) |
  | code | ported | 3 | code | kind: code, diff, log | – | rest, wrapped, highlight | – | anchor | background: plain, tinted (plain; plain). gutterFace: sans, mono (mono; mono) |
  | virtual-list | ported | 2 | list, log, feed | anchor: start, end | – | rest, paging, pinned | start-reached, end-reached | – | – |
  | document-frame | drafted | 3 | document | – | – | loading, rest, error | load | – | – |
  | table | ported | 3 | table, grid | – | – | rest, highlight | sort, select | anchor | – |
  | tabs | drafted | 3 | tablist, tab | – | – | rest, selected, disabled | change, close | press | – |
  | key | ported | 3 | button | kind: char, fn | sm, md, lg | rest, pressed, armed, locked, disabled | press | press | – |
  | sash | ported | 3 | separator | orientation: vertical, horizontal | – | rest, dragging, at-minimum, at-maximum, disabled | drag-start, drag, drag-end, reset | – | – |
  | file-drop | drafted | 3 | button | – | – | rest, over, busy, error, disabled | files | – | – |

  **Generalised from the lineage** (the ported rows):
  - press: variants are motion's PRESS_KINDS, imported.
  - row: the product's row kinds became the registry's `rowKinds`; the product state "archived" was dropped (a project shows it through its state domains); "highlight" and the anchor capability were added. Lead, Fact and Trail became RowLead, RowFact and RowTrail over the registry: a status ref is a `StateRef<R>`, a version-control letter became a `code` lead or fact, a branch fact a `code` fact, an age fact a `time` fact, and a count's words a copy message that takes the count; avatar kinds became a label, colour and picture; a `swatch` lead was added. Recipe `lift` takes a tokens ShapeRole, `action` motion's SWIPE_ACTION_SHAPES.
  - section: label case and label face moved to the theme's vocabulary; a `toggle` event was added for the collapsed state.
  - status-mark: the six product state domains became the registry's `states`; the word-or-code form moved to the theme's vocabulary and the busy animation to StateEntry.activity.
  - badge: the variant "needs" is now "attention". tag: "git" is now "code", the face moved to the vocabulary, the radius takes a ShapeRole, and a data colour comes through EntityColor.
  - chip: the product's background-task kind is now "status", a chip that carries any registry state.
  - decision: the three consent answers as events became one `decide` event; the options and their placement roles are props.
  - sheet: kinds action, compose and confirm are now modal, standalone and confirm; the sizes are "fit" plus motion's SHEET_DETENTS; "minimised" is spelt "minimized", as in motion.
  - message: the three product authors became the registry's `speakers`.
  - avatar: kinds "account" and "machine" are now "person" and "device"; a data colour comes through EntityColor.
  - bar and icon: their recipe params (material, stroke) moved to the theme; bar's "minimised" is "minimized".
  - notice gained a `timeout` event; code moved to tier 3; button, chip, field, section, card, code, decision, message, link, stat and table became anchors.
  - live-region, key, sash, link, popover, menu and virtual-list come from the web components named in the lineage; stat, table and empty-state's shape from nestfinder's kit.

  **Neutral props.** R is the registry, N the node type; `?` marks an optional prop; every entry with `anchor?: AnchorRef` is an anchor.

  | Primitive | Props |
  |---|---|
  | text | text: Label; role?: TextRole; level?: 1..6; children?: N |
  | icon | icon: IconOf<R>; size?; label?: Label (absent: decorative) |
  | stack | fill?; rail?; gap?: SpaceStep; align?: LayoutAlign (start, center, end, stretch); children: N |
  | inline | steady?: boolean (keeps the height of small buttons); spread?: boolean (the first child at the start, the rest at the end); gap?; align?; wrap?: boolean; children: N |
  | grid | columns: number or "fit"; minColumn?: number; gap?; children: N |
  | inset | space: SpaceStep; inline?: SpaceStep (at the start and end); readable?; children: N |
  | page | title: Label; paper?: boolean; restoreKey?: string; children: N |
  | divider | orientation? |
  | press | kind: PressKind; label?: Label; disabled?; onPress?(); onLongPress?(); onCancel?(); children: N |
  | button | variant?; size?; label: Label (required, also for icon-only); icon?; iconOnly?; busy?; disabled?; onPress?(); onMenu?() (split); anchor? |
  | link | href: string; label: Label; target?: internal, external; onPress?(); onPeek?(); anchor? |
  | field | label; labelHidden?; help?, error?, placeholder?: Label; size?; disabled?; readOnly?; anchor?; and by kind: text or multiline (value: string; maxLength?; onInput?, onChange?, onSubmit?), select (value; options: OptionProps[]; onChange?), tags (value: readonly string[]; onChange?) |
  | form | label?: Label; busy?; onSubmit(); children: N |
  | switch | label: Label; checked: boolean; busy?; disabled?; onChange?(checked) |
  | checkbox | label: Label; checked: boolean or "mixed"; disabled?; onChange?(checked) |
  | segmented | label: Label; labelled?; options: OptionProps<IconOf<R>>[] (value, label, icon?, disabled?); value: string; size?; disabled?; onChange?(value) |
  | chip | kind?; label: Label; size?; icon?; pressed?; count?; status?: StateRef<R>; disabled?; onToggle?(pressed); onRemove?(); onOpen?(); anchor? |
  | search | label: Label; query: string; empty?: boolean; placeholder?: Label; scopes?: OptionProps[]; scope?: string; open?; onQuery(query); onScope?(scope); onClose?() |
  | list | label?: Label; role?: list, listbox, tree; children: N |
  | row | kind: RowKindOf<R>; title: Label; lead?: RowLead<R>; facts?: RowFact<R>[]; trail?: RowTrail<R>; size?; role?; level?; expanded?; selected?; current?; unseen?; disabled?; loading?; offered?: ActionOf<R>[]; toggled?: ToggleOf<R>[] (the toggle actions that are on; each shows its inverse label and icon); onOpen?(); onAction?(action: ActionOf<R>); onPeek?(); onExpand?(expanded); onSwipeOpen?(side: SwipeSide); onSwipeClose?(); anchor? |
  | section | label?: Label; variant?; count?; action?: ActionProps ({ label: Label; onPress() }); footer?: Label; collapsed?; onToggle?(collapsed); children: N; anchor? |
  | card | variant?; title?: Label; subtitle?: Label; foldable?; folded?; busy? (the title names what happens now); onToggle?(folded); children: N; anchor? |
  | key-value | items: { key: Label; value: Label }[]; anchor? |
  | stat | label: Label; value: Label; delta?: Label; deltaTone?: positive, negative; anchor? |
  | notice | placement; tone?: StatusTone; title?: Label; message?: Label; icon?; other?: ActionProps, action?: ActionProps (they stand in this order); dismissible?; onDismiss?(reason: NoticeDismissReason) (person, timeout or evicted; a timeout is reported through it) |
  | live-region | text: Label; live?: status, alert; hidden?: boolean |
  | empty-state | kind?; title: Label; body?: Label; icon?; action?: ActionProps |
  | progress | label: Label; value?: number (0 to 1; absent: indeterminate) |
  | badge | tone?; size?; count? (absent: a dot); label?: Label |
  | tag | kind?; label: Label; tone?: StatusTone; color?: EntityColor (a dot) |
  | status-mark | state: StateRef<R>; size?; showWord? |
  | swatch | color: EntityColor; label?: Label; size? |
  | avatar | kind?; label: Label; src?: string; icon?; color?: EntityColor; presence?: online, offline; size? |
  | image | src: string; alt: Label or null (decorative); width?; height? |
  | sheet | kind; title: Label; open: boolean; placement?: center, side; size?; detents?: SheetDetent[]; rank?: number; source?: AnchorRef; initialFocus: first, content, none; dismissible?; onDismiss?(); onDetent?(detent); onMinimizeChange?(minimized); children: N; actions?: N |
  | menu | label: Label; items: MenuItemProps[] (id, label, hint?: Label, icon?, danger?, disabled?, checked?, shortcut?: string, section?: MenuSection, copy?: string, run?(hit: MenuHit)); value?: string (the chosen item: the items are choices); children?: N (the target); trigger?: MenuTrigger ({ label: Label; name?: Label; placement?: below, above }; with neither: open while mounted); layout?: row, block, inline; more?: always, on-demand, none; surface?: MenuSurface; onPoint?(active); textTarget?(); onTarget?(point); onSelect?(id); onDismiss?() |
  | popover | label: Label; open; anchor: AnchorRef; placement?; align?: start, center, end; initialFocus?: first, none; onDismiss(); children: N |
  | peek | variant; label: Label; open; anchor: AnchorRef; items?: MenuItemProps[]; preview?: N; onSelect?(id); onDismiss() |
  | drawer | label: Label; open; edge?; onDismiss(); children: N |
  | bar | edge; title?: Label; leading?: N; trailing?: N; children?: N |
  | toolbar | label: Label; children: N |
  | message | speaker: SpeakerOf<R>; title?: Label; at?: number; nameHidden?; under?: N (a quiet line under the bubble); streaming?; children: N; anchor? |
  | composer | label: Label; value: string; placeholder?: Label; state?; queued?: number; sendKey?: SendKey; controls?: N (in a row under the draft, before the buttons); focusRef?: (focus: (() => void) \| null) => void; onChange(value); onSend(value); onQueue?(value); onStop?(); paused?: "send" \| "stop" (cannot be used for a moment); onAttach?() |
  | decision | variant?; title: Label; body?: N; options: DecisionOption[] ({ id; label: Label; role: primary, secondary, danger }; primary stands last, the others in the order given); state?: a decision state other than "highlight"; onDecide(id); anchor? |
  | code | kind?; code: DataLabel; language?: string; label?: Label; wrap?; anchor? |
  | virtual-list | label: Label; items: readonly T[]; itemKey(item); renderItem(item, index): N; anchor: start, end; host: self, ancestor; role?; estimateSize?; endRequest?: number; showItem?: { key }; holdPrependDuringGesture?; tabFrom?: number; skip?: ActionProps; jump?: ActionProps & { labelHidden? }; onStartReached?(); onEndReached?() |
  | document-frame | title: Label; src: string; onLoad?() |
  | table | label: Label; columns: TableColumn[] ({ id; label: Label; align?: start, end; sortable? }); rows: { id; cells: Record<string, Label> }[]; sort?: { column; direction: ascending, descending }; onSort?(column); onSelect?(row); anchor? |
  | tabs | label: Label; tabs: { id; label: Label; closable?; disabled? }[]; value: string; onChange(id); onClose?(id) |
  | key | label: Label; icon?; kind?; size?; modifier?: off, armed, locked; disabled?; onPress() |
  | sash | label: Label; orientation?; value?: { now; min; max } (px); reversed?; atMinimum?; atMaximum?; disabled?; onDragStart(); onDrag(delta); onDragEnd(); onReset?() |
  | file-drop | label: Label; accept?: string[]; multiple?; busy?; error?: Label; disabled?; onFiles(files: DroppedFile[]) (name, type, size, blob) |

  Types defined for these props: Anchorable, ActionProps, OptionProps<I>, MenuItemProps<I>, MenuTrigger, MenuPlacement, MenuLayout, MenuMore, RowLead<R>, RowFact<R>, RowTrail<R>, LayoutAlign, DeltaTone, Presence, PopoverAlign, SheetInitialFocus, SheetPlacement, DecisionRole, DecisionOption, VirtualListHost, TableColumn, ColumnAlign, SortDirection, KeyModifier, DroppedFile, ComponentName<P>, and one `<Primitive>Props` interface per row (FieldProps is a union by kind).

  `./specimens` exports SAMPLE_REGISTRY and SPECIMENS, typed against `PrimitiveProps<SampleRegistry, SpecimenSlot>` and covering every variant × state: each variant (or registry key on a registry-driven axis) in each state, except the pairs its props rule out (a character key is never a modifier), and each size at the base state. A state the props cannot reach (pressed, held, dragging, focused, highlight, entering, leaving and the like) is marked `drive: "harness"` for the renderer's harness to drive, with `how` from HARNESS_STEPS saying how it gets there; SPECIMEN_NOW is the instant every specimen time is written at. A row kind's swipe states are forbidden where its sample actions cannot reach them, derived from the sample registry: open needs an action on a side, armed an edge that arms (`edgeArms`), leaving an arming edge that commits remove; so `forbiddenPairs("row")` is plain:open, draft:armed, plain:armed, draft:leaving and plain:leaving. `./catalogue` exports `catalogue(): CatalogueJson` for agents: per primitive its contract, recipe params with both presets, every prop with its type and a sentence, each event with the prop that reports it, and its specimen names; at the top a glossary of the entry fields, what each capability and content module is, every named type written out (`types`) and the registry's shape and rules; built from the tables so it cannot drift; the type text of every closed set is derived from its owner. `./testing` exports `viewportContract`, `preferenceSourceContract`, `preferenceStoreContract`, `materialHostContract`, `fontSourceContract`, `scrollMemoryContract` and `highlighterContract`, each with a `describe<Seam>Conformance(make, api, o?)`. Their subjects: `{ source, change() }` for viewport and preference-source, `{ store, corrupt(), failStorage() }` for preference-store, `{ host, plainer(), frostBudget: number | null }` for material-host, `{ source, faces, missing }` for font-source, `{ highlighter, clock: FakeClock, anchor(), detached(), isHighlighted(a) }` for highlighter, and the seam itself for scroll-memory. The fakes are `./testing/viewport` (`fakeViewport(init?): FakeViewport`, with `current()` and `emit(v)`), `./testing/preference-source` (`fakePreferenceSource(init?): FakePreferenceSource`, with `set(p)`), `./testing/preference-store` (`memoryPreferenceStore(init?)`, with `saved`, `corrupt()` and `fail(on: boolean)`), `./testing/material-host` (`fakeMaterialHost({ frostBudget? }): FakeMaterialHost`, with `registered()`, `granted(id)` and `solid(on)`; past its budget a surface gets "hairline"), `./testing/font-source` (`memoryFontSource()`, with `loaded`), `./testing/scroll-memory` (memoryScrollMemory, also on the root as a renderer's default) and `./testing/highlighter` (`recordingHighlighter({ clock? }): Highlighter & { calls: readonly { op: "highlight"|"scrollTo"; anchor: AnchorRef; ms?: number }[]; highlighted(): readonly AnchorRef[] }`). fakeMaterialHost refuses a material outside MATERIALS or a priority that is not finite, and fakeViewport a length that is negative or not finite. `./testing/harness` holds the renderer-harness types only; each renderer publishes its own harness against them, so ui-contracts never imports theme.

  The composer's Return follows the person's send key: while an input method composes, Return is the method's; Cmd/Ctrl+Return always sends; a touch keyboard's Return always writes a line; with send key "return" a bare Return on a hardware keyboard sends, except inside a code block or a list, and Shift or Alt with Return writes a line; with "mod-return" Return writes a line. A renderer that cannot tell the keyboard counts a coarse primary pointer as a touch keyboard.

  The reducers return effects and never read a clock or move focus. sheetLayerReducer orders the open sheets of one surface by rank, then opening order (a confirm outranks; a reopened sheet keeps its place); Escape, the shared scrim and a drag dismiss only the top sheet, never a non-dismissible one, which swallows them; closing the top returns focus to its source, else to the new top; an open that changes ranks so another open sheet becomes the top moves focus into it, a sheet that opens on top takes focus by its initialFocus, and closing a lower sheet moves no focus. An unknown sheet kind throws. The one shared scrim belongs to the lowest sheet. app-shell's layer stack across the app sorts its sheet entries with `compareSheetLayers`. openRowReducer keeps one row open: opening another closes the first, and a press elsewhere or a scroll puts it away. noticeReducer shows one toast: a newer one evicts the shown one with a dismiss effect, a toast times out after NOTICE_MS (5 s, 10 s with an action) or stays with `ms: null`, its timer waits for `arm` when shown unarmed, it pauses while the toast is hovered or focused and resumes with the time left, never more than the timer started with when the clock steps back (an unknown hold throws), and a timer's token keeps a late timeout from closing a restarted toast. Every exit the owner did not make itself (eviction, timeout, the person's dismissal) reaches it as a dismiss effect; the owner's own close tells no one. roving skips disabled items, wraps or stays at the end, and handles Home, End, the orientation's arrows and right-to-left. rowNameParts words a row's facts once for both renderers: a time through the Formatter, a count through its own message, a status as its state's word; a time or count that is not a finite number is left out. Each event reaches the owner through one callback prop, `eventProp(id, event)`: on + the event in PascalCase, unless EVENT_PROPS routes it (a section's, an empty state's and a notice's action is `action.onPress`; a notice's timeout is `onDismiss`). eventProp throws InvariantError for a primitive or event outside CONTRACTS. The reducers throw InvariantError on a state or event that is not an object, an id that is not a non-empty string, a flag that is not a boolean (dismissible, action, armed, on; roving's wrap), a sheet source that is not an AnchorRef and a state they did not make (no layers list or counter, no shown slot or timer counter, no open slot); openRowReducer refuses a side other than lead or trail, and roving an orientation, dir or disabled list outside its shape. Every error names the function that threw it.
- **Depends on**: tokens (TEXT_ROLES, SHAPE_ROLES, STATUS_TONES, MATERIALS, MODES, parseHex, and the types StatusTone, SpaceStep, TextRole, Hex, Mode, Material, FontFace), icons (IconSet; defineIcons for the sample registry), copy (`isLabel`, and the types Label, DataLabel, Formatter, TimeStyle), base (Cancel, Clock; `jsonEqual` in `./testing`; `./testing/clock` fakeClock in `./testing/highlighter` and the FakeClock type in `./testing` and `./testing/harness`), result (InvariantError, from `./invariant`), motion (the root's PRESS_KINDS, SWIPE_SIDES and SwipeSide and `./layout`'s SWIPE_ACTION_SHAPES and SHEET_DETENTS as contract and recipe values; the `./testing` fake types in `./testing/harness`). zod is a required peer: the root builds RECIPE_SCHEMAS. contract-kit is an optional peer, used only by `./testing`. guards (dev) for the catalogue and recipe snapshot tests.
- **Injected seams**: UiRegistry. PreferenceSource, PreferenceStore, ViewportSource, MaterialHost, FontSource, ScrollMemory and Highlighter are owned here; the manifest lists them under `keel.seams` as `viewport`, `preference-store`, `preference-source`, `material-host`, `font-source`, `scroll-memory` and `highlighter`. Formatter comes from copy and Clock from base.
- **Conformance kit**: Type tests check that Variant, Size, State and every RecipeParams entry are closed literal unions, that owned values come from their owners, that CONTRACTS, RECIPE_VALUES and PrimitiveProps are total over PrimitiveId with one component name per primitive, that no shown prop is a bare string, and that an unknown icon or action in a registry is a compile error. Registry fixtures accept a legal table and reject each rule, from an untyped caller: an edge action that is not reversible, reversal "none" not behind commit "confirm", more than three actions per side, a consent action (marked `consent`, or a key that reads as consent, inflected, negated or prefixed) on a row kind, a toggle without an inverseLabel, duplicate state codes within a domain, and a row kind naming an unknown action or one action twice. Untyped fixtures also reject an unknown commit, reversal, tone, activity or align, a missing icon, label, word or code, and an icon outside the set; inherited names such as "toString" find nothing. A COMPOSER_RETURN fixture pins each of the 32 idle cells, and checks that it never sends while an input method composes or on a bare Return from a touch keyboard. Reducer fixtures cover rank and opening order, top-only dismissal, a non-dismissible top, focus return, one open row, toast eviction, the paused, armed and held timer, a late timeout, the person's dismissal against the owner's close, and roving keys with wrap and right-to-left. SPECIMENS are checked to cover every variant × state pair the plan does not forbid and every size, to set the props they name, and to drive through the harness every state no prop can reach. A committed snapshot holds the recipe values last published; RECIPE_CHANGES must cover every value, param and primitive removed since then, each retirement landing on a current name or a stated drop, and a value added back is current again; the snapshot is updated (never in CI) only after that check passes. Recipe params are checked against RESERVED_RECIPE_PARAMS, their primitive's states and its axis. `highlighterContract` checks that a highlight lasts its time on the clock, that a repeated highlight restarts it, that two anchors are independent, and that highlight and scrollTo never throw on a detached or unknown AnchorRef. The other contracts check that a viewport subscriber is called at once and on change with the new viewport, that a preference subscriber is not called at once, that a store loads null when empty or unreadable, neither rejects when its storage fails, and ends back-to-back saves on the last one, that a material host applies at once, never grants a richer material, turns every live handle solid when it turns plainer, never applies to a cancelled handle, and past its frost budget lets the lowest priority fall back first, that font loading never rejects and that links, where a source has them, are stable (a source without links skips that case with a reason), and that scroll memory ignores a non-finite offset. The catalogue's type text for every axis, size and role prop is checked against CONTRACTS (per member where the props are a union by kind), every literal in a type text is quoted, every specimen gives exactly the props its member takes, the catalogue defines every type name its prop types use, and its events and callback props are checked equal; a test holds the contract's events and the callback props equal. The exported tables are checked frozen, and the catalogue snapshot test uses guards/snapshot as a dev dependency.
- **Lineage**:
  - mobile-code `core/src/design/{primitives,languages,row-actions,row-gestures}.ts`, `web/src/ui/{Sheet,ListRow,LiveText,Popover,Menu,KeyCap,Sash,Link}.tsx`, research docs 28, 62, 63, 68: kept are total tables over the primitive ids (primitives.ts:620, :753), the row-action table and edge rules, state tables, the LiveText rule (features never write role=status), Sheet's rank and kind, the one shared scrim under the lowest sheet, a toast's paused timer, and the Composer Return table of doc 28, now keyed on the person's send key. Fixed: primitives.ts imported product schemas and motion, and props were declared per DOM component. Product row kinds, state domains and authors became registry keys, and theme facts (label case and face, state form, icon stroke, bar material) left the recipe params. The sheet's fixed z-index rank became a relative rank. Primitives in real use outside ui/ (LiveText 47 imports, Popover 17, KeyCap 7, Menu 6, Sash 3, Link 3) are added.
  - nestfinder `packages/kit/src/catalogue.ts`: kept is a machine-readable catalogue tested for staleness, plus Stat. Fixed: the catalogue described a kit that pages could restyle.
  - timetracking `ProjectDot`, `StackedBar`, `StatTile`: data colours and stat tiles are kept. Fixed: hand-drawn hex is replaced by EntityColor on Tag, Avatar and Swatch.
- **Not included**: navigation tab bars (tabs covers document strips only). RadioGroup (no import outside ui/; covered by Row lead "select"). SplitKey (one use; it is a Button with a menu). Chart primitives (figures draws charts without a renderer; theme exposes the chart lines). Product speakers (they come from the registry). A Formatter or Clock definition (copy and base own them). Typeahead in roving (no lineage). A zod-free root: RECIPE_SCHEMAS sits on the root, so importing the root loads zod; a `./schema` subpath like tokens' waits for a measured cost.

### theme

- **What it is**: The design language as one versioned JSON `ThemeDocument`. It holds token seeds, form overrides, per-surface materials, a brand block, icon stroke, a recipe table that is total over primitives, and vocabulary picks. Committed files and CI parse strictly. Stored or server-sent documents parse leniently: retired values are replaced by their named replacement, and every replacement is reported. The schema composes ui-contracts' RECIPE_SCHEMAS. The lenient parse maps a retired primitive (`recipePrimitiveReplacement`), then a retired param (`recipeParamReplacement`), then a retired value under the resulting param (`recipeReplacement`), and reports each; a null replacement drops the stored key and reports it. `defineTheme` is a typed wrapper for documents written as TypeScript literals. The root is neutral data and checks. Projections live in `./web` and `./native`.
- **Public surface** (`.`, `./authoring`, `./web`, `./native` and `./testing` are all neutral):
```ts
export interface FormOverrides { readonly density?: Density; readonly textSize?: number }
export interface MaterialParams { readonly blur: number; readonly opacity: number }
export interface ThemeDocument<Id extends string = string> {
  readonly version: number; readonly id: Id; readonly label: string; readonly parent?: string; readonly note?: string;
  readonly defaultMode: Mode | "system"; readonly brand?: { name: string; initial: string; gradient?: readonly [Hex, Hex] };
  readonly tokens: TokenSeeds; readonly form: Readonly<Record<Form, FormOverrides>>;          // phone: {} is explicit
  readonly chart?: { readonly scheme: ChartScheme; readonly light: ChartLines; readonly dark: ChartLines };
  readonly material: { surfaces: Readonly<Record<MaterialSurface, Material>>; frost: MaterialParams };
  readonly icons: { stroke: IconStroke }; readonly recipes: RecipeParams;                   // spread a preset explicitly
  readonly vocabulary: { stateForm: "word"|"code"; labelCase: "sentence"|"upper"; factFace: "sans"|"mono"; timeStyle: "compact"|"relative"|"clock" };
}
export const THEME_VERSION: number; export const ThemeDocumentSchema: z.ZodType<ThemeDocument>;
export const THEME_JSON_SCHEMA: Readonly<Record<string, unknown>>;                             // for agents and the studio
export type Theme<Id extends string = string> = ThemeDocument<Id> & { readonly [checked]: true };
export type ThemeIssueKind = "schema"|"contrast"|"material-legibility"|"series-distance"|"field-text-floor"|"concentric"|"inert";
export interface ThemeIssue { kind: ThemeIssueKind; path: string; message: string; mode?: Mode; form?: Form; ratio?: number; min?: number }
export const ThemeFailures: Failures<{ invalid: { issues: ThemeIssue[] }; "unknown-version": { version: number } }> =
  defineFailures({ invalid: z.object({ issues: z.array(ThemeIssueSchema) }),
    "unknown-version": z.object({ version: z.number() }) });
export type ThemeFailure = FailureOf<typeof ThemeFailures>;
export interface Parsed<Id extends string> { theme: Theme<Id>; issues: readonly ThemeIssue[]; replaced: readonly { path: string; from: string; to: string | null }[] }
export function migrateTheme(doc: unknown): Result<{ doc: unknown; applied: readonly number[] }, ThemeFailure>;
export function parseTheme(doc: unknown, mode: "strict" | "lenient"): Result<Parsed<string>, ThemeFailure>;
  // strict: any issue fails. lenient: named replacements applied and reported, contrast misses reported in issues
export function checkTheme(doc: unknown): readonly ThemeIssue[];
export function defineTheme<const Id extends string>(doc: ThemeDocument<Id>): Theme<Id>;   // strict; InvariantError on issues
export interface ThemeSet<Id extends string> { readonly themes: readonly Theme<Id>[]; get(id: string): Theme<Id> | undefined; add<const Next extends string>(theme: Theme<Next>): ThemeSet<Id | Next> }
export function themeSet<const T extends readonly Theme[]>(...t: T): ThemeSet<T[number]["id"]>; // add(theme) for runtime docs
// ./fixtures (neutral)
export const paper: Theme<"paper">, ledger: Theme<"ledger">, harnessThemes: ThemeSet<string>;
export function resolveTheme(t: Theme, mode: Mode, form: Form, prefs?: Pick<Preferences,"reducedTransparency"|"increasedContrast">): ResolvedTheme;
// ./web
export const LAYER_ORDER: "@layer ui.reset, ui.tokens, ui.base, ui.recipes, ui.states, ui.content, app;";
export function projectWeb(t: Theme, o?: { scope?: ":root" | ":host" | { instance: string } }): { readonly css: string };
export function rootAttributes(c: { theme: string; mode: Mode; form: Form; pointer: PointerKind }): Readonly<Record<`data-${string}`, string>>;
export function firstPaint(t: Theme, c: ThemeChoice, o: { storageKey: string; fonts?: readonly string[] }): { readonly headHtml: string };
// ./native
export function projectNative(t: Theme, mode: Mode, form: Form): NativeTheme;
// ./testing
export const SAMPLE_BACKDROPS: readonly Hex[];
export interface ThemeSuite { themes: readonly Theme[]; snapshot?(name: string, text: string): void }
export const themeContract: Contract<ThemeSuite>;
export function describeThemeConformance(make: () => ThemeSuite, api: TestApi): void;
```
Version 2 adds an independent popover material and an optional three-line chart palette. Version 1 documents migrate with solid popovers and keep their original recipes and colours. Current keys win collisions with retired keys. A parsed document is frozen. A theme set refuses duplicate ids and returns a new set on add. Form overrides select density and body size in px. ResolvedTheme replaces seeds with resolved tokens and carries the selected form and mode. NativeTheme replaces those tokens with native values. The web sheet also supplies the recipe, material, stroke and vocabulary picks. First paint uses the saved mode only for the supplied theme.

The [authoring helpers](../../packages/theme/README.md) compose Sea glass, Clay and Paper by section. A lock keeps that part of the working theme when switching presets. The application owns the document ID. A Studio project also preserves the seed, accent strength, ground choice and locks. Those belong to editing and stay out of the application document.

Use the contrast floor for each role. Page and raised backgrounds can be close in tone. The generator gives chart marks their own contrast and pairwise separation checks, then pairs colour with dashes and markers. Resolve chart lines in the current scope, including the fallback for older themes. Renderers use the same tokens for nested radii, field size, control density and motion pace. The two sheet detents belong to one interaction and share a material. Popovers have an independent material. System accessibility settings take priority over preview choices.

The provisional frost check composites the elevated ground at the chosen opacity over each backdrop and requires 4.5:1 for primary text. Blur is in px. Opaque or zero-blur frost and a gradient with identical stops are inert. Series colours must stay at least 8 units apart after contrast adjustment. With concentric corners, a row radius cannot exceed its card radius or a card radius its surface radius.

- **Depends on**: tokens, icons, ui-contracts, result, copy (TIME_STYLES), device (the neutral FORM_BREAKPOINT_PX for `./web`) and zod (peer). contract-kit is used only by `./testing`. guards (dev, own tests only).
- **Injected seams**: none at run time. The person's choice persists through PreferenceStore. Runtime documents arrive from the app and go through `parseTheme(doc, "lenient")`.
- **Conformance kit**: `themeContract` strictly parses each document and, for each mode × form, checks the contrast floor table, text on frost over SAMPLE_BACKDROPS, ΔE distance between series colours, field text of at least 16 px on the web, concentric radii, and inert picks. It passes each projection (projectWeb css, projectNative JSON per theme × mode × form) to the suite's snapshot callback when one is given. The snapshot callers are theme’s own tests, ui-conformance’s self-tests and apps; each passes a callback that calls guards/snapshot compareSnapshot from its own tests. Migration fixtures turn every historical version into the current one. A lenient fixture loads a retired value and reports its replacement.
- **Lineage**:
  - mobile-code `core/src/design/{languages,presets,project,committed}.ts`, `web/src/ui/skins/*/skin.css`, `web/src/theme/design-theme.ts`, `web/design-theme-plugin.ts`: kept are the total recipe record, vocabulary with factFace, persisted ids, the first-paint boot script, `[data-form=desktop]` values, and a switch inside startViewTransition. Fixed: a language was spread over option ids, a separate desktop selection and a hand-written skin.css.
  - nestfinder `packages/theme/src/{schema,candidates,selection}.ts`: versioning with parent and note, and frost parameters, are kept. Fixed: glass had no fallback.
- **Not included**: per-theme CSS or components. An implicit `extends` merge (it would bring back fallbacks). Foreign-format exporters (project code over ResolvedTheme). Logo artwork (an asset the app gives its shell). A palette of its own for figures (they draw in the chart lines, text and status colours that the theme already checks).

### figures

- **What it is**: Small figures for reports and dashboards as pure functions from data, paint and width to a drawing, and from a drawing to an SVG string. A figure looks complete in any valid theme and needs no DOM, so a page, a phone app, a server and a PDF show the same one. Figures are building blocks: a project picks, combines or ignores them.
- **Public surface** (neutral):
```ts
import type { ChartLines, Tokens } from "tokens";
export type Ink = `#${string}` | `var(--${string})`;
export interface FigurePaint { ground: Ink; text: Ink; muted: Ink; line: Ink; quiet: Ink; series: readonly [Ink, Ink, Ink];
  tone: Record<"success" | "warning" | "danger", Ink>; font: string; radius: number }
export function tokenPaint(tokens: Tokens, lines: ChartLines): FigurePaint;      // fixed colours of one mode
export function variablePaint(tokens: Pick<Tokens, "radius">): FigurePaint;      // the CSS variables of theme/web
export interface FigureDrawing { width: number; height: number; label: string; nodes: readonly FigureNode[]; hits: readonly FigureHit[] }
export type FigureNode;   // rect, line, circle, path or text, with the attribute names of React and React Native
export interface FigureHit { id: string; x: number; y: number; width: number; height: number; label: string;
  conversation?: string; time?: { from: number; to: number } }   // seconds of that conversation
export function figureSvg(drawing: FigureDrawing): string;
```
- **Paint**: The one thing a figure knows about a look. `tokenPaint` fills it from resolved tokens and the output of `resolveChartLines`, both passed in, so figures does not depend on theme. The general series tokens are not used: they are the same in every shipped preset. CSS variables let a page switch between light and dark; fixed values serve PDFs, images and phone apps. A chart line can lie close to the danger colour (measured distance 4 to 5, against a floor of 8 between series), so a status always has a shape and a label, and steps are drawn in text ink. More than three groups are told apart by position and label. Marks without a judgement are drawn in text ink.
- **Output**: `label` is the text alternative. `hits` are the positions a page needs for tooltips, switches or sound. React and React Native draw the nodes themselves; everything else uses the string.
- **Text and size**: Without a DOM label widths are estimated, deliberately wide, and a project can pass its own `measure(text, size, weight)`. A label that does not fit moves beside its mark or is listed below the figure. It is never dropped. Width is an input, with a separate layout where shrinking would make labels unreadable. Labels and number formats come from outside, in any language.
- **Figures**, each free-standing: `rateRows` (value, base, interval, change), `rateGroups` (one to three groups on one scale, with counts), `differenceRows` (around a zero line), `rateTrend` (one rate per period, with the range that the earlier ones let expect), `spreadRows` (a small distribution per group with its median, middle half and 9 in 10), `shareCurve` (answered within, or still open after), `conversationStrip` (a lane per voice and one for steps), `voiceStrip` (one lane, to be stacked on a shared clock by the page), `conversationOverview` (one thin row per conversation, from the start or lined up at a mark). Ranges are an option that moves nothing. Where speech may be missing, a figure says so and never draws the gap as silence. Groups are told apart by colour, by the markers and dashes of `CHART_MARKS`, and by words.
- **Planned**: a trend with its expected range.
- **checkPaint**: text contrast 4.5, mark contrast 3 and a distance of 8 among series and among status colours. Colours behind CSS variables are named as unchecked.
- **Depends on**: tokens (Tokens, ChartLines, toCssVariables), base (escapeAttribute), result (InvariantError). metrics (Rate, Conversation and the measures the figures draw). theme is a dev dependency of the tests.
- **Injected seams**: none. Paint, width and labels are arguments.
- **Conformance kit**: every label appears at four widths, ranges move nothing, strips line up; one drawing against its exact string, with escaping and rounding; a position that is not finite throws; every CSS variable of `variablePaint` is defined by theme's web projection.
- **Not included**: axes, legends and scales for arbitrary charts. Charts tied to cells and slides, which report-ui owns. Colour maths, which tokens owns.

### ui-guard

- **What it is**: A rule pack on guards that turns "app code uses primitives only" into a failing check. It ships guards `Rule` objects for whole-tree and in-memory scans, the same rules as ESLint-compatible objects run by oxlint's JS plugin host, and Stylelint rules for renderer CSS and for apps being migrated. It has no scanner, parser or ledger of its own. Banning platform globals in neutral code belongs to dev-config's oxlint-neutral preset. `no-literal-copy` keeps words out of app code: it flags non-whitespace JSX text; string or template literals in the attributes title, label, placeholder, aria-label, alt and inverseLabel and in any prop the registry module declares as Label; and `{ data: <literal> }` objects used as a Label. It is on in `app`, on with ledger reason `migration` in `app-placement`, and off in `renderer`. The `contentScopes` globs exempt it like the other rules.
- **Public surface** (`.` node, `./stylelint` node):
```ts
export type UiRuleId = "no-intrinsic-elements" | "no-style-props" | "no-look-literals" | "no-foreign-ui-imports"
  | "no-deep-imports" | "no-theme-branch" | "no-css-imports" | "no-literal-live-roles" | "state-words-from-registry"
  | "no-literal-copy";
export const UI_LEDGER_REASONS: readonly ["migration", "content-scope"];
export type UiProfile = "app" | "app-placement" | "renderer";   // strict new apps | migrating apps | renderer packages
export interface UiGuardOptions { readonly renderer: "ui-web" | "ui-native"; readonly contentScopes?: readonly string[];
  readonly allowImports?: readonly string[]; readonly registryModule?: string; readonly registrySource?: SourceFile }
export function uiRules(profile: UiProfile, o: UiGuardOptions): readonly Rule[];         // guards Rule, reasons = UI_LEDGER_REASONS
export const uiPlants: Readonly<Record<UiRuleId, SourceFile>>;                            // anti-vacuity plants; no-literal-copy plants <Button>Save</Button>
export const eslintPlugin: { meta: { name: string }; rules: Readonly<Record<UiRuleId, unknown>>;   // includes "no-literal-copy"
  configs: { app(o: UiGuardOptions): unknown; renderer: unknown } };
// ./stylelint
export type StyleRuleId = "contract-selectors-only" | "token-values-only" | "placement-only" | "layer-required";
export const stylePlants: Readonly<Record<StyleRuleId, SourceFile>>;
export const stylelintPlugins: readonly unknown[];
export const styleRules: (profile: UiProfile) => readonly Rule[];                        // the same checks for runGuard
```
- **Depends on**: ui-contracts (primitive ids), guards (Rule, runGuard, scanSources, LedgerRow, @babel/parser), dev-config. postcss is a dependency and stylelint an optional peer.
- **Injected seams**: contentScopes (globs where intrinsic elements are legal, such as a map canvas), registryModule (the project registry path), registrySource (its text for an in-memory scan), and the project's ledger file, read by guards. Direct Label properties come from the registry's TypeScript declarations and the primitive catalogue. The default export serves oxlint's JS host. The Stylelint peer is needed only for `./stylelint`.
- **Conformance kit**: guards/testing `expectCaught` for each rule's plant, plus a passing and a failing snippet per rule. For no-literal-copy, `<Button label={labels.save} />` and `<Row title={{ data: item.name }} />` pass, and `<Button>Save</Button>` and `<Row title={{ data: "Inbox" }} />` fail. A self-scan holds the renderers to the renderer profile. Ledger behaviour (shrink-only, due, transient) is guards' and is tested there.
- **Lineage**:
  - mobile-code `web/test/{ui-control-guard,ui-style-guard,ui-surface-guard,input-zoom-guard}.test.ts`, `helpers/ui-guard-scan.ts`, `ui-guard-ledger.ts`: kept are raw controls only in the UI layer, placement-only consumer CSS, no look literals, ledgers with due waves, and no style props. Fixed: these were project-specific Babel scanners inside vitest.
  - nestfinder `apps/agent/src/page-check.ts`: kept is checking agent-written files in memory with a transient result. Fixed: it was product code; the page check now calls guards' `scanSources` with `uiRules("app", …)`.
- **Not included**: autofixers that rewrite markup into primitives (migration is judgement work, and the ledger tracks it). A neutral profile and no-platform-globals (owned by dev-config).

### ui-conformance

- **What it is**: The conformance kit for TypeScript renderers and theme sets. Its contract-kit suites run in Vitest. Cases cover reachable contract states, events, role and name, an accessibility tree equal across themes, hit boxes of at least HIT_MIN, keyboard behaviour, the sheet-layer cases from mobile-code doc 68, virtual-list anchoring and replay of the kernel's pointer traces. Each renderer publishes its harness at ./testing/harness, typed by ui-contracts, so no runtime package imports this tooling package.
- **Public surface** (`.` neutral):
```ts
export type { AccessibleNode, PointerTrace, RenderedSpecimen, HarnessContext, RendererHarness } from "ui-contracts/testing/harness";
export interface RendererSuiteOptions<R extends UiRegistry> { themes: readonly Theme[]; registry: R; formatter: Formatter; only?: readonly PrimitiveId[] }
export function rendererContract<R extends UiRegistry>(o: RendererSuiteOptions<R>): Contract<RendererHarness<R>>;
export function describeRendererConformance<R extends UiRegistry>(make: () => RendererHarness<R>, api: VitestApi, o: RendererSuiteOptions<R>): void;
export const TRACES: Readonly<Record<"swipeCommit"|"swipeRest"|"swipeFling"|"swipeDisarm"|"swipeConfirmEdge"|"sheetUp"
  |"sheetFlingDown"|"sheetDismiss"|"longPress"|"pressCancel", PointerTrace>>;
export function createHarnessFakes(): Omit<HarnessContext, "themeId"|"mode"|"form"|"pointer"|"formatter">;
  // instances built from base/testing/clock, motion/testing/* and ui-contracts/testing/*; it defines no fakes itself
```
  `createHarnessFakes` composes the owners' fakes into one instance; it defines no fake, and toolkit-check's fake-owner check allows this composition.
- **Depends on**: ui-contracts, theme, motion, base, contract-kit, copy (Formatter type). vitest is a peer.
- **Injected seams**. The web harness in ui-web `./testing/harness` uses RendererHarness from ui-contracts and Testing Library in browser mode on WebKit and Chromium. Native libraries use platform tests and the portable interaction examples.
- **Conformance kit**: this package is the kit. The text reference passes with a resting state. The same case must reject a renderer that reports pressed on that specimen. Each harness drives transient states before observation. A virtual list reports signed pixel drift across append, prepend, repin and viewport changes while pinned and away. Theme projection snapshots use the shared themes from `theme/fixtures`.
- **Lineage**:
  - mobile-code `web/test/language-parity.test.tsx`, `web/src/ui/specimens.ts`, `ListRow.swipe-commit/rest.test.tsx`, `Sheet.release.test.tsx`, research doc 68, `web/src/chat/thread/Thread.tsx` (#586 prepend anchor, repin, initial bottom): kept are accessibility parity across languages, specimens for every state, the swipe and sheet pins, and the anchoring behaviours. Fixed: these were tied to React DOM and the app's files, and doc 68's list was prose. They are now cases that a second renderer or a later dialog-library swap must pass.
- **Not included**: pixel diffing between web and native (fixtures pin behaviour; visual review uses the specimen grid). End-to-end suites. Fakes of its own (base, motion and ui-contracts own them).

### ui-web

Menu accepts a target as children, or brings a button of its own with trigger. Every menu draws its items the same way. A single set of commands serves right-click, More and keyboard invocation. Peek places the menu at a viewport point or the initiating control. On phones with touch every menu is a Sheet with its label as the title, and no menu on a touch screen shows shortcuts. Items stand in sections with a line between them, and ui-contracts orders them, so every renderer shows the same menu. Undo and Redo stand first, because entries that depend on the selection would otherwise move them between two presses. One host policy can change the commands of every menu that names its surface, or leave the context gesture to the browser. The ready commands cover text, links and images. Text commands delegate to the editing owner through a captured TextMenuTarget. Clipboard changes require a current range and a successful transfer. Fields change through the browser's editing command, which keeps its undo history. The renderer's few words are one copy namespace, uiCopy, which every host registers. It lives in ui-contracts, because another renderer shows the same words. The browser cases exercise invocation, dismissal, undo and focus return.

The optional structured editor lives in [report-ui](app-surface.md#report-ui). The ui-web preview entry accepts only text and table rows. It escapes them into a sandboxed srcdoc frame whose content security policy blocks external loads. URL-backed DocumentFrame content can fetch subresources even inside the sandbox. The host must authorize the URL and serve an appropriate response policy to restrict network access. Neither entry needs a chat session.

- **What it is**: The React DOM renderer. `createUi(registry)` returns `WebUi<R>`, including `PrimitiveComponents<R, ReactNode>` and a ShellFrame that keeps the dock mounted through mode changes. The shell supplies the form and keyboard inset. The frame measures its own space, draws the divider and gives it the limits that space allows. A sheet is a centred dialog on a wide screen and rises from the bottom on a phone. With `placement="side"` it stands beside the page. A Page gives such a sheet a column of 320 px beside its content when the content keeps 420 px, else lets it lie over its end. The page also owns the place at its bottom edge for notices with `placement="page"`, so neither moves the text. It shows one of them at a time, the last that came, and no button comes under a pointer that has just pressed another. On a page lower than 480 px a notice has two lines and waits for an open card or a toast. A popover stays inside the window and the page of its anchor. It takes the side with more room when the given one is too low, scrolls inside, and stays at the edge when its anchor is scrolled away. A Switch or a labelled Segmented in a Section is one line of settings with the control at the end. Sheets, drawers, menus and popovers share one focus return and register with the optional `layers` host. One keeper per document holds the focus when a focused control goes away: it goes to what stands in its place in the same part, else to the part itself. In a whole pane its text or message box takes it, never a button nearby. A layer over the page keeps the Tab key, and a toast belongs to its round. A sheet that stands as a column is a part of the page and does not. The same module decides whether the ring shows, by the last input being a key or a pointer. A bar measures itself, and below 560 px what states follows the title on a second line of the same height. A scoped provider ignores the `layers` host. The header remains reachable in home mode. One plain-CSS system in declared cascade layers styles them. Selectors key only on `.ui-*` classes and contract `data-*` attributes, and visual values come from `--ui-*` tokens. Radix sits under Sheet, Menu and Popover. The virtualiser is @tanstack/react-virtual with use-stick-to-bottom. Gestures run the motion kernel through pointer events and Web Animations. Mount UiProvider inside CopyProvider. Labels and the default formatter follow its `useLabel` and `useFormatter` hooks.
- **Public surface** (all browser, except `./vite`, which is node):
```ts
export interface UiProviderProps { themes: ThemeSet<string>; preferences: PreferenceStore; form: Form;   // form from the shell
  menuPolicy?: MenuPolicy;   // reaches every menu that names its surface; the words come from ui-contracts' uiCopy
  scoped?: boolean; // embedded previews keep root attributes and variables on their own instance
  viewport?: ViewportSource; prefs?: PreferenceSource; haptics?: Haptics; scheduler?: FrameScheduler; materials?: MaterialHost;
  formatter?: Formatter; clock?: Clock; fonts?: FontSource; keyboard?: KeyboardSlot; scrollMemory?: ScrollMemory;
  layers?: LayerHost; // Back closes the top layer; scoped providers ignore it
  children: ReactNode }
export function createUi<const R extends UiRegistry>(registry: R): WebUi<R>;
export type WebUi<R extends UiRegistry> = PrimitiveComponents<R, ReactNode> & {
  ShellFrame(p: ShellFrameProps<ReactNode>): JSX.Element;
  UiProvider(p: UiProviderProps): JSX.Element;
  useThemeChoice(): { choice: ThemeChoice; set(c: Partial<ThemeChoice>): void };   // swaps inside startViewTransition
  useAnchor(): [ref: (el: HTMLElement | null) => void, anchor: AnchorRef];
  useAnchorActions(): Highlighter;   // ui-contracts seam; sets the "highlight" state
  useLayer(layer: Omit<Layer, "id"> | null): void;   // for a layer the app draws itself
  useNotices(): { show(n: NoticeInput): () => void };   // call the result to take the notice away
  useNarrow(): boolean;   // inside a Bar narrower than 560 px
  useTouch(): boolean;   // a finger points, so there is no keyboard to give a hint about
};
// defaults: visualViewport ViewportSource (keyboard, safe areas, device corner), matchMedia PreferenceSource, rAF scheduler,
// navigator.vibrate haptics, copy useFormatter, base systemClock, device createKeyboardSlot, frost-only MaterialHost
// (solid under reduced transparency or increased contrast; applies through MaterialHandle.apply), ui-contracts' memoryScrollMemory;
// Return keys go through composerReturn, a coarse primary pointer counting as a touch keyboard
// ./markdown (Streamdown + Shiki)  ./terminal (xterm 6 + WebGL)  ./editor (CodeMirror 6)
export function Markdown(p: { children: string; streaming?: boolean }): ReactElement;
export function Terminal(p: { label: Label; value: string; onData?(data: string): void; onResize?(columns: number, rows: number): void }): ReactElement;
export function Editor(p: { label: Label; value: string; readOnly?: boolean; onChange?(value: string): void }): ReactElement;
// ./vite  themePlugin({ themes }): LAYER_ORDER before every stylesheet link, firstPaint CSS and boot script
// ./styles.css supplies the layered rules. Mount ./catalog on its own route.
export const CATALOG_PATH = "/catalog";
export function Catalog(p: { themes: ThemeSet<string>; form?: Form; mode?: Mode; initial?: string }): JSX.Element;
// ./testing/harness
export { harnessThemes } from "@keel-kit/theme/fixtures";
export interface WebHarness<R extends UiRegistry> extends RendererHarness<R> {
  renderApp(node: ReactNode, ctx: HarnessContext, options?: { provider?: boolean; namespaces?: readonly CopyNamespace[] }): Promise<RenderedSpecimen>;
}
export function webHarness<R extends UiRegistry>(o: { registry: R; themes: ThemeSet<string> }): WebHarness<R>;
```
- **Depends on**: theme (`./web`), tokens, ui-contracts, motion, icons, copy (`./react`, useFormatter), device (KeyboardSlot, display mode), base (systemClock), ui-conformance (dev), contract-kit (dev; vitestApi for its own conformance tests). Peers: react 19 and react-dom 19; @testing-library/react and @testing-library/dom are optional peers for `./testing/harness`. Dependencies: dom-accessibility-api, @radix-ui/react-dialog 1.1.16, @radix-ui/react-popover, @radix-ui/react-dropdown-menu, @floating-ui/react-dom (Peek), @tanstack/react-virtual, use-stick-to-bottom, and shiki, streamdown, @xterm/xterm with addon-fit and addon-webgl, and codemirror with @codemirror/view and @codemirror/commands, each in its own subpath only.
- **Injected seams**: UiRegistry, PreferenceStore, Form, and every seam in UiProviderProps (each has a default).
- **Conformance kit**: ui-web's tests run describeRendererConformance(() => webHarness(...), vitestApi, o) on WebKit and Chromium, with ui-conformance and contract-kit (for vitestApi) as dev dependencies. Components are declared `satisfies PrimitiveComponents<R, ReactNode>`. PostCSS AST tests check four things: selectors use only `.ui-*` plus contract attributes, visual values use `var(--ui-*)` with inheritance and transparency allowed for structural rules, each recipe value has exactly one rule, and every rule is in a declared layer. A build-output test checks that `./vite` puts LAYER_ORDER before every stylesheet link, including lazy chunks. The case "request card and proposal for one requestKey" runs in chat-ui's suite on these primitives.
- **Lineage**:
  - mobile-code `web/src/ui/*` (ui.css, Sheet, ListRow, LiveText, Popover, Menu, KeyCap, Sash, VirtualList), `sheet-drag.ts`, `swipe-tray.ts`, `chat/thread/Thread.tsx`, `glass/glass-prefs.ts`, `web/test/ui-css.test.ts`, research docs 47 and 68: kept is everything measured on the iPhone (visualViewport keyboard slot, single scroll host, safe areas, pointer-capture swipe and sheet drag, inert and focus return, 16 px fields, Radix Dialog with the doc 68 behaviours, Thread anchoring, portalling out of blurred ancestors). Fixed: no cascade layers, Button and Sheet importing glass, Popover importing the chat keyboard slot (now MaterialHost and device's KeyboardSlot), per-skin selectors, and a local Intl formatter.
  - nestfinder `packages/kit/src` (cva + Tailwind): the small, agent-friendly API is kept. Fixed: the className escape.
  - timetracking question and proposal cards: these become Decision.
- **Not included**: Tailwind inside primitives (apps may not style, and plain CSS can be proven by AST tests). A refraction lens effect (not planned). Base UI as the first dialog layer (a later swap must pass the doc 68 cases). Shells, routes and shortcut sheets (app-shell). Storybook (replaced by `./catalog` plus theme-studio). A Formatter implementation.

### theme-studio

- **What it is**: A mountable React surface for authoring and checking a design language. It can be mounted inside an app's route or run from a local CLI host. It shows seed knobs, the contrast matrix, material legibility, inert picks, every primitive × state × mode × form, the product's own preview frames, a comparison of two themes, history, and optional consensus across several people. A save that fails a strict parse is refused and the issues are shown.
- **Public surface** (`.` browser; `./node` node; `./testing`, `./testing/theme-store` neutral):
```ts
export interface ThemeRecord { readonly doc: ThemeDocument; readonly savedAt: number; readonly by?: string }
export interface ThemeStore { list(): Promise<readonly { id: string; label: string; owner?: string }[]>;
  load(id: string): Promise<ThemeRecord | null>; save(doc: ThemeDocument, note?: string): Promise<Result<ThemeRecord, ThemeFailure>>;
  history?(id: string): Promise<readonly ThemeRecord[]> }
export interface PreviewFrame { readonly id: string; readonly label: Label; render(): ReactNode }
export interface PickAggregator { readonly people: readonly string[]; consensus(docs: readonly ThemeDocument[]): ThemeDocument }
export type StudioView = "seeds" | "contrast" | "materials" | "specimens" | "frames" | "compare" | "history";
export function ThemeStudio(p: { store: ThemeStore; registry: UiRegistry; frames?: readonly PreviewFrame[];
  aggregate?: PickAggregator; views?: readonly StudioView[]; clock?: Clock }): JSX.Element;
export function scaffoldTheme(id: string, preset: keyof typeof RECIPE_PRESETS, seeds?: Partial<TokenSeeds>): ThemeDocument;
// ./node   fileStore(dir: string): ThemeStore   (JSON documents plus history files, written with file-store writeFileAtomic)
// keel-studio new <id> --from sea-glass|clay|paper|rounded|ledger --out themes/<id>.json
// keel-studio generate <id> --seed "#007e75" --out themes/<id>.json
// keel-studio check themes/*.json
// keel-studio open themes/*.json [--registry …] [--port …]
// ./testing  themeStoreContract, describeThemeStoreConformance(make, api)   ./testing/theme-store  memoryThemeStore()
```
- **Depends on**: theme, tokens, ui-contracts, ui-web (`./catalog`), copy (Label), base, result, file-store (`./node` only). contract-kit is used only by `./testing`. vite is used by the CLI host only.
- **Injected seams**: ThemeStore, PreviewFrame[], PickAggregator (optional), Clock.
- **Conformance kit**: `themeStoreContract` covers the round trip, a strict parse on save, a lenient parse on load and ordered history. Every preset's scaffold passes `themeContract`.
- **Editing.** The default workspace groups controls into colours, shape, typography, layout and spacing, surfaces and motion. The trip preview shows text and a chart. The coastal map puts changing colours behind the popover and draggable sheet. Compare revisions in independent scopes. Undo and redo act on the working draft. Use Inspect for the existing specimen catalogue, product frames and detailed checks. Passing an explicit list of views retains the focused editor.
- **Agent guidance.** The [theme skill](../../plugins/keel/skills/theme/SKILL.md) uses the same deterministic authoring helpers through the CLI. The generated JSON, local preview and validation report work offline with installed dependencies.
- **Mounting and storage.** [Theme studio](../../packages/theme-studio/README.md) runs under CopyProvider with the renderer stylesheet. The editor uses typed primitives and passes the app profile of ui-guard. The catalogue and guide share the renderer’s SpecimenPlayer to drive interactive states. The scoped provider isolates the draft, saved comparison and catalogue even when two revisions share an id. A document with legibility or inert-pick issues opens for repair. History is newest first, includes the current document and restores a draft. The local host binds to loopback, serves a Vite build and accepts same-origin saves only for the selected files. Only use trusted registry modules.
- **Adoption plan.** In nestfinder, load the existing palette choices into theme documents, supply the app registry and preview frames, then compare both modes and forms before retiring its editor. In mobile-code, keep the app route and authorization, replace its editor with the mounted surface and verify saved revisions under the existing store.
- **Lineage**:
  - nestfinder `apps/studio/src` (Knobs, ContrastReport, CandidateRail, History), `vite-plugins/studio-store.ts`: kept are knobs, the contrast report, history and JSON persistence. Fixed: it picked a palette only.
  - mobile-code `web/src/design-studio/route.ts`: kept is the studio as an in-app route. Fixed: it was bound to one app's registry.
- **Not included**: editing TypeScript theme source (documents are JSON). AI theme generation inside the studio (agents write documents against THEME_JSON_SCHEMA). Storybook.

### Native renderers

[ui-apple](../../native/apple/README.md) and [ui-compose](../../native/compose/README.md) provide the native transcript with its row actions, a theme reader, and the primitives button, section, row and the confirm sheet. SwiftUI hosts a UIKit table for the transcript on iOS. Jetpack Compose uses a lazy list on Android. Both read one versioned file with the light and dark values, written by `nativeThemeFile` in theme. The confirm sheet is the system alert on iOS and the Material dialog on Android, so it keeps each platform's look. The [mobile comparison](../../examples/native-comparison/README.md) remains available to compare implementation costs and interaction quality. React Native has no production renderer role.

The [native boundary](../../native/README.md) describes the host contract, accessible actions and ownership of stable identity. The first libraries cover a subset of the primitive catalogue. Applications supply content and state. A theme projection can travel as data. A renderer node, callback or live scroll reference is bound locally. The TypeScript ui-guard renderer option `ui-native` still applies to TypeScript sources only.

## Vocabulary shared with other domains

**Defined here for others.**
- tokens: Hex, Mode, Oklch, ColorRole, StatusTone, ShapeRole, TextRole, SpaceStep, Duration, DurationScale, Density, Material, MaterialSurface, FontFace, TokenSeeds, Tokens, parseHex, legibleOn.
- motion: SpringParams, PressKind, the calibration table, FrameScheduler, Haptics, HapticKind.
- icons: IconGlyph, IconSet, defineIcons, IconStroke, BaseIconId, iconDrawing (IconDrawing, IconPaint) and iconSvg.
- ui-contracts: Form, FORMS, PointerKind, POINTER_KINDS, HIT_MIN, PrimitiveId, CONTENT_IDS, ContractData, CONTRACTS, Variant/Size/State, PrimitiveProps, PrimitiveComponents, PageProps, AnchorRef, anchorRef, EntityColor, parseEntityColor, RecipeParams, RECIPE_VALUES, RECIPE_SCHEMAS, RECIPE_PRESETS, RECIPE_CHANGES, recipeReplacement, recipeParamReplacement, recipePrimitiveReplacement, recipeAttributes, RESERVED_RECIPE_PARAMS, UiRegistry, RowAction, RowKindSpec, StateEntry, SpeakerSpec, SpeakerOf, IconOf, ActionOf, RowKindOf, StateRef, edgeArms, rowMenuActions, SendKey, COMPOSER_RETURN, composerReturn, ReturnContext, compareSheetLayers, sheetRank, LAYER_KINDS, Layer, LayerHost, PaneRange, PANE_WIDTHS, ShellDivider, NOTICE_MS, the seams Preferences, PreferenceSource, PreferenceStore, ThemeChoice, Viewport, Insets, ViewportSource, MaterialHandle, MaterialHost, FontSource, ScrollMemory (and memoryScrollMemory) and Highlighter, and the harness types at `./testing/harness`: AccessibleNode, PointerSample, PointerTrace, RenderedSpecimen, HarnessContext and RendererHarness.
- figures: FigurePaint, Ink, FigureDrawing, FigureNode, FigureHit, figureSvg, tokenPaint, variablePaint, checkPaint and the figures themselves.
- theme: ThemeDocument, Theme, ThemeSet, ResolvedTheme (the input for any exporter, including mail), ThemeIssue, ThemeFailures, THEME_JSON_SCHEMA, LAYER_ORDER, firstPaint, ThemeSuite.
- ui-conformance: rendererContract, RendererSuiteOptions, TRACES, createHarnessFakes. ui-web: webHarness. theme-studio: ThemeStore, PreviewFrame, PickAggregator.
- Persisted strings: theme ids, primitive ids and recipe values. On the web: CSS custom properties `--ui-*`, root attributes `data-theme`, `data-mode`, `data-form` and `data-pointer`, and recipe attributes `data-<param>`.

**Consumers.** device takes Form and ViewportSource, and tests against `fakeViewport` from `ui-contracts/testing/viewport`. app-shell passes Form to UiProvider; app-shell's sessionScrollMemory implements ui-contracts' ScrollMemory (get, set) for Page `restoreKey`; app-shell's layer reducer orders its sheet entries with `compareSheetLayers` and `sheetRank`, while the sheet stack inside one surface is `sheetLayerReducer`; and app-shell composes Page, Bar, Drawer, Sheet, Peek, Sash, Tabs and Segmented under ui-guard's app profile. chat-ui composes VirtualList, Message, Code, `./markdown`, Decision and Composer. It relies on `composerReturn`, passing the person's send key, and it renders request_open and ask.posted through one RequestCard. chat-ui's suite types its harness with ui-contracts' RendererHarness, and chat-ui's and app-shell's renderer cases run on ui-web `./testing/harness` as a dev dependency. agent-view consumes ui-contracts' Highlighter, which ui-web's `useAnchorActions` returns, through the "highlight" contract state. Servers call theme/web `firstPaint` for theme documents they load at run time. nestfinder's agent consumes `ui-contracts/catalogue` and THEME_JSON_SCHEMA and accepts a page only when guards' `scanSources` with ui-guard's rules is clean and not transient.

**Imported from other domains.** From copy: Label, DataLabel, MessageRef, Formatter, TimeStyle, isLabel, createFormatter and `./react` useLabel. copy also owns the Formatter contract. From base: Clock, Cancel, systemClock, jsonEqual, and the fake clock at base/testing/clock. From result: Result, defineFailures, InvariantError. From contract-kit: Contract, defineContract, runContract, TestApi, VitestApi, vitestApi (ui-web takes vitestApi as a dev dependency). From device: KeyboardSlot and createKeyboardSlot, FORM_BREAKPOINT_PX, display mode. From guards (dev only): compareSnapshot in ui-contracts' and theme's own tests, and Rule, runGuard, scanSources and LedgerRow in ui-guard (tooling). From dev-config: the base oxlint (including oxlint-neutral), tsconfig and Biome presets. From file-store: writeFileAtomic. From drivers: measure-harness, ios-device and drive sessions, for on-device measurement.

**Release rule.** Adding a primitive or a required recipe param is a major release of ui-contracts and theme. It ships in one changeset together with the RECIPE_CHANGES entry, the preset update and the migration.

## Browser measurements

In a locally installed reference with 2,000 rows, headless WebKit and Chromium both recorded a 0 px bottom gap on every sampled frame while text streamed and while the viewport shrank from 393 × 852 to 393 × 566. After scrolling away, the same visible row kept its offset through prepend, streaming and resize. `use-stick-to-bottom` tracks when the reader scrolls away. TanStack Virtual owns offsets. Correcting mutations before paint and observing later size changes avoids a transient gap. The stick library's own content target stopped one pixel short in this setup.

**Physical iPhone trial (iOS 26.7.3, standalone, 402 CSS px wide).** The installed app exposed the same 2,000 synthetic messages to a mobile-code reference and a ui-web view. On ui-web, per-frame geometry measured a 0 px bottom gap across 199 samples during streaming. With the reader away from the end, the same visible row held its offset in all 205 streaming and 107 prepend samples. The reference returned to the end during the scripted scroll and lost the tracked row on prepend, so it did not provide a matching drift baseline. Identical driver drags moved the two scroll hosts 614 and 624 CSS px respectively. Both sheets had a 17 ms 95th percentile frame interval. A keyboard focus moved the top controls offscreen on ui-web. The position recovered on blur. The chat surface accepted text and sent it. A later check found that the first Send tap blurred the field. The viewport frame kept the header in view in browser replay and in Safari’s native tree. The focus change passed browser touch and mouse checks. An installed iPhone recheck of the first tap remains open. These observations cover one run.

The page sampled animation frames at a median of 17 ms. A separate signed harness recording decoded 198 of 369 frames, with a median 32.7 ms clock gap. Neither establishes 120 Hz parity. Paired keyboard lag, rubber banding, swipe and sheet trajectories and the alternative list comparison remain open.

**Installed web app in the iOS simulator.** With 2,000 messages and the hardware keyboard accessory, the first Send tap kept the field focused. The bottom gap was zero at each sampled checkpoint. After scrolling back, the same row stayed 50 CSS px above the list edge while a reply streamed and 40 messages were prepended. Tapping Stream while editing exposed a separate failure. Between pointer down and click, blur moved the control by 68 CSS px. Tracking the reveal pan until the viewport returned kept the control in place. The first tap then started a reply and preserved the draft. After a details sheet closed, one send lost focus. The composer now restores the active field on a completed pointer click. A repeat send preserved focus and accepted more typing without another tap. The software keyboard and physical-device timing still need separate checks.

## Measurements before choices are final

Each web measurement runs as an installed PWA on a current iPhone (current iOS 26.x), driven by measure-harness on ios-device: `home`, `guard com.apple.springboard` and `taplabel <app name>` open the installed web app from the home screen; a guard stays in effect for the rest of the script, so input in the web app needs a guard on the web app's own bundle id, or no guard. The screen recording with the harness clock gives frame timing. rAF timestamps and PerformanceObserver entries are logged by the page under test itself; attaching Safari Web Inspector over USB is not part of ios-device until a measured need. Each number is recorded with its method, iOS version and confidence. Simulator numbers do not count. Each calibration value is labelled measured or tuned by eye.

- **M1 baseline.** Run mobile-code's current transcript, composer, swipe list and sheet, then the same screens rebuilt from ui-web's first cut. Measured: scroll momentum and rubber band, bottom-bar and home-indicator behaviour, anchoring drift in px while tokens stream into a 2,000-row transcript, prepend drift during history paging, keyboard-tracking lag in frames including the standalone viewport-shrink bug, and 120 Hz frame pacing for swipe commit and sheet settle. To pass, every metric is within one frame, anchoring and prepend drift are 0 px, and the TRACES reproduce the 10 pt lock, the 62% arm and the 1,000 px/s fling. virtua runs through the same anchoring cases. If it matches with less code, it replaces the TanStack and use-stick-to-bottom pair.
- **M2 theme switch.** Swap CSS variables and `data-theme` inside startViewTransition between two structurally different themes, with the transcript mounted. Budget: one 100 ms frame.
- **M3 material legibility.** Sample on-device contrast of text on frost bars over busy, light, dark and saturated content. The results set SAMPLE_BACKDROPS and the floor in themeContract. Until then, the floor is tuned by eye.
- **M4 first-chunk budget.** The baseline is mobile-code's main chunk, 1,371,305 B with gzip -9 (all JS 2,905,199 B). Record galley on ui-web with `./markdown`, `./terminal` and `./editor` lazy. mobile-code must show no growth after adoption.
- **M5 lazy layer order.** The `./vite` build-output test plus one on-device check confirm that styles from lazy chunks keep their layer rank.
- **N1 native interaction.** Check stable identity during history changes and streaming, keyboard movement, cancelled gestures, action labels, VoiceOver and TalkBack on the corresponding devices. Record platform and input method separately.
- **N2 native theme switch.** Measure each renderer with the same theme projection, message count and visible content. Compare on hardware before adopting a frame budget.
- Re-run M1 on every major iOS release, because Safari changes can invalidate measured rules.
- **ui-contracts values.** None of its numbers is measured yet. HIT_MIN (44 px coarse, 24 px fine) is the design's value: 24 is WCAG 2.5.8's target size, 44 the touch size. The 5,000 ms of NOTICE_MS, its 10,000 ms with an action and a confirm outranking the sheet it asks about are choices. An action has more time, because the way to it by keyboard takes longer. SCROLL_MEMORY_LIMIT (500 keys) is an estimate of a few hundred pages per session. Each stays until a measurement replaces it.

## Decisions

- **Rendering stack.** The web renderer uses React DOM. Mobile implementations share stable vocabulary, projected theme values and behavioral fixtures. React bindings can reuse the TypeScript harness directly. Platform implementations need their own adapters for rendering, input and accessibility observations.
- **React Native code on the web.** Apps using React Native Web can adopt themes and tokens immediately and plan their transition to ui-web alongside the first production mobile renderer.
