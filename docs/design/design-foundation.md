# Design foundation

This domain lets one product define a design language and have it applied everywhere. A theme is a versioned JSON document. Renderers draw primitives whose contracts live in neutral packages, and guards stop app code from styling outside those primitives. Every design decision lives in a renderer-neutral core (tokens, motion, icons, ui-contracts, theme). The renderers (ui-web, ui-native) only draw. Each fact has one owner. Closed enums are declared `as const satisfies`. A stored document never silently falls back to a default: every retired value names its replacement. Calibration measured on a real iPhone (gesture thresholds, springs, hit targets) is not themeable. Every seam is injected and has a contract-kit contract.

## Packages

| Package | Layer | Wave | Purpose |
|---|---|---|---|
| tokens | core | 1 | Colour maths, palette generators and the closed token vocabulary every theme fills. |
| motion | core | 1 | Pure motion kernel: springs, rubber band, fling, velocity, detents, swipe reducer, press frames, morph plans, and the layout maths under ./layout. |
| icons | core | 1 | Platform-neutral glyph path data with a closed base set and defineIcons for project sets. |
| ui-contracts | core | 4 | Single owner of every primitive's typed contract: ids, closed variants, states, neutral props, registry types using copy's Label; UI runtime seams (incl. ScrollMemory and Highlighter) and the RendererHarness types at ./testing/harness. |
| theme | core | 5 | The design language as a versioned ThemeDocument, with migration, parsing, completeness and contrast checks, and per-renderer projections. |
| ui-guard | tooling | 5 | Rule pack on guards that turns "app code uses primitives only" into a failing check, with ESLint, oxlint and Stylelint rules. |
| ui-conformance | tooling | 6 | Suites every renderer and theme must pass: rendererContract, per-primitive cases, accessibility-tree parity, TRACES and harness fakes; harness types from ui-contracts. |
| ui-web | surface | 6 | React DOM renderer: createUi(registry) primitives that satisfy the contracts, layered CSS, terminal, editor and markdown subpaths. |
| theme-studio | tooling | 8 | Mountable surface and CLI for authoring and checking a design language across themes, modes and forms. |
| ui-native | surface | 9 | React Native renderer: createUi(registry) satisfying the same primitive contracts with Reanimated, Gesture Handler and FlashList. |

Every package declares `keel.layer` and a per-subpath `keel.platforms` map. zod 4 is a peer dependency. Expected failures return `Result` from result. Only `InvariantError` is thrown, and only for programmer bugs such as an invalid typed literal.

### tokens

- **What it is**: It owns colour maths (OKLCH, contrast, compositing, legibility adjustment), the ramp and series generators, and the closed token vocabulary: colour roles, status tones, shape roles, text roles, space steps, durations, elevation, density and materials. `resolveTokens` turns a few seeds into a full token set for one mode. Two projections are generated from that one value, CSS variables and native values, so neither platform parses the other's strings.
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
export const MATERIAL_SURFACES = ["bar","sheet","peek","menu","drawer","notice","card","toolbar"] as const;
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

- **What it is**: The pure motion kernel, plus the calibration measured on the iPhone. Renderers drive it through an injected FrameScheduler. Side effects (haptics, commits, springs) come back as return values. The root imports only result's import-free `./invariant`. Gesture geometry, including whether an edge arms, is passed in as plain numbers and booleans. `./layout` holds the neutral layout maths both renderers draw from: a sheet's frame, a swipe row's actions, a morph's stretch, content paint and hand-off, and the control lenses.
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
- **Injected seams**: FrameScheduler, seam id `frame-scheduler` (rAF on the web, a Reanimated frame callback on native). Haptics, seam id `haptics` (navigator.vibrate on the web, expo-haptics on native). The manifest lists both under `keel.seams`, and each contract carries its id.
- **Errors**: a value outside a closed set (a swipe event kind, a morph kind or direction, a press kind, a sheet detent, a swipe-action shape or a `sheetSettleSpring` target string other than "dismiss" and "minimize", from an untyped caller, a bug) throws `InvariantError` from result's `./invariant`, the root's only import, naming it. A non-finite number throws `InvariantError` the same way wherever the kernel would carry it forward into later state or effects: a swipe event's x, y, shown or vx, `sheetSettleSpring`'s from and numeric to, a velocity sample, and `runSpring`'s x0, target, velocity, jump, response, damping and eps; `runSpring.to` also refuses a response or eps that is not above 0 and a negative damping. A row width that is not finite is not an error: it counts as unmeasured.
- **Conformance kit**: `kernelContract` replays every golden trace of the root and `./layout` (swipe commit, rest, fling, disarm, a confirm edge that never arms, every binding swipe threshold at its boundary, a row not yet measured, detent releases and settle springs, spring samples, rubber band, morph plans, boxes and retargets, sheet frames, swipe action layouts, stretch, content paint, hand-off and the lenses). It fails on a fixture with no function and on a function with no fixture. The seam contracts cover cancel-before-fire, a cancel by an earlier callback of the same frame, monotonic frame timestamps and play-never-throws.
- **Lineage**:
  - mobile-code `core/src/motion/{constants,spring,physics,velocity,detents,swipe,press,morph,lens}.ts`, `core/fixtures/motion`, `core/test/fixtures.test.ts`: the whole kernel, its calibration, the layout maths, two-way fixture coverage and its golden values, (response, damping) springs and separate open and close morph tuning are kept. Fixed: swipe.ts and primitives.ts imported each other in a cycle, component-named springs sat in kernel types (a released sheet's spring now comes back as parameters), a row width that was never measured was caught only by a schema, and web helpers sat in the kernel (they move to ui-web).
- **Not included**: per-theme gesture motion and per-call threshold overrides (measured thresholds are binding). Animation drivers (renderers own them). zod, and helpers for reduced motion (that is renderer code). Haptic vibration durations stay in the web renderer: they feed navigator.vibrate, while native haptics take kinds, so they are not shared.

### icons

- **What it is**: Glyphs as path data on a 24-unit grid, with a closed generic base set. `defineIcons` lets a project close its own set on top of the base set. `iconDrawing` owns how a glyph becomes SVG attributes; the web draws inline SVG and native draws react-native-svg from it, and `iconSvg` writes it as a string for images, emails, server-rendered pages and snapshots. A theme sets only the stroke.
- **Public surface** (`.`, `./lucide` and `./testing` neutral; `./lucide` takes an optional lucide peer):
```ts
// fill "current" marks a shape filled instead of stroked; iconDrawing owns how each shape is drawn.
export type IconShape = { readonly d: string; readonly fill?: "none" | "current" }
  | { readonly circle: readonly [cx: number, cy: number, r: number]; readonly fill?: "none" | "current" };
export interface IconGlyph { readonly grid: 24; readonly shapes: readonly IconShape[] }
export const BASE_ICON_IDS = ["add","archive","arrow-down","arrow-left","arrow-right","arrow-up","attach","calendar","check","check-circle",
  "chevron-down","chevron-left","chevron-right","chevron-up","clock","close","copy","delete","download","edit","error",
  "filter","home","info","link","lock","menu","more","pin","unpin","refresh","search","send","settings","share","sort",
  "star","stop","upload","user","warning","mic","image","external","undo"] as const;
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
- **Drawing as SVG**: `iconDrawing` is the one owner of the drawing rule. It returns the root `<svg>` attributes and one element per shape, named as SVG names them; ui-web and ui-native map the names to their props (`stroke-width` to `strokeWidth`), add their own size and aria-hidden, and add no drawing attribute of their own. The stroke and fill sit on the root, so a shape carries only its geometry and, when filled, its fill. `iconSvg` builds on it for places without a renderer:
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

- **What it is**: The single owner of every primitive's contract: ids, closed variants, sizes and states, tiers, the neutral props type per primitive, recipe schemas with a change log, the form and pointer axes, the project registry shape, the headless reducers, the UI runtime seams and the renderer-harness types every renderer publishes against. Neither renderer declares props of its own. Words shown by primitives are `Label`s from copy, and time comes from base.
- **Public surface** (all neutral; `./catalogue`, `./specimens`, `./testing`, `./testing/<seam>`, and `./testing/harness`, which holds types only):
```ts
import type { Label, MessageRef, Formatter } from "copy"; import type { Clock } from "base";
export const PRIMITIVE_IDS = ["text","icon","stack","inline","grid","inset","page","divider","press","button","link","field",
  "form","switch","checkbox","segmented","chip","search","list","row","section","card","key-value","stat","notice","live-region",
  "empty-state","progress","badge","tag","status-mark","swatch","avatar","image","sheet","menu","popover","peek","drawer","bar",
  "toolbar","message","composer","decision","code","virtual-list","document-frame","table","tabs","key","sash","file-drop"] as const; // persisted
export const CONTENT_IDS = ["markdown", "terminal", "editor"] as const;  // lazy content modules, outside recipes
export const FORMS = ["phone", "desktop"] as const; export type Form = (typeof FORMS)[number];
export type PointerKind = "coarse" | "fine"; export const HIT_MIN = { coarse: 44, fine: 24 } as const;
export const CONTRACTS = {/* role, variants, sizes, states (incl. "highlight" on anchorable primitives), tier */} as const satisfies { [P in PrimitiveId]: ContractData };
export type Variant<P> = …; export type Size<P> = …; export type State<P> = …;   // closed literal unions
export const RECIPE_SCHEMAS = {/* closed z.enum params */} as const satisfies { [P in PrimitiveId]: z.ZodObject };
export type RecipeParams = { [P in PrimitiveId]: z.infer<(typeof RECIPE_SCHEMAS)[P]> };
export const RECIPE_PRESETS: { readonly rounded: RecipeParams; readonly ledger: RecipeParams };
export const RECIPE_CHANGES: readonly RecipeChange[];  // {since, primitive, param, kind: added|retired, value, replacement}
export function recipeAttributes<P extends PrimitiveId>(id: P, p: RecipeParams[P]): Readonly<Record<`data-${string}`, string>>;
// registry: passed to createUi, never augmented globally
export interface RowAction<I> { label: Label; inverseLabel?: Label; icon: I; tone: StatusTone | "accent";
  commit: "remove"|"toggle"|"open"|"confirm"|"more"; reversal: "undo"|"inverse"|"retained"|"none" }
export interface StateEntry<I> { word: Label; code: string; tone: StatusTone; glyph?: I; activity: "none"|"pulse"|"spin" }
export interface SpeakerSpec<I> { label: Label; glyph?: I; align: "start"|"end"|"center" }
export interface UiRegistry<I, A, K, S> { icons: IconSet<I>; actions: Record<A, RowAction<I>>; rowKinds: Record<K, RowKindSpec<A>>;
  states: Record<string, Record<string, StateEntry<I>>>; speakers: Record<S, SpeakerSpec<I>> }
export function defineRegistry<const R extends UiRegistry>(r: R): R;   // violations throw InvariantError
// neutral props: AnchorRef (opaque), EntityColor, PrimitiveProps<R>, PrimitiveComponents<R>; e.g.
//   PageProps { title: Label; restoreKey?: string }  RowProps { title: Label; … }  MessageProps { speaker: SpeakerOf<R>; title?: Label; at?: number }
//   SheetProps { kind: "modal"|"standalone"|"confirm"; size; detents?; rank?; source?: AnchorRef; initialFocus: … }
//   VirtualListProps<T> { anchor: "start"|"end"; host: "self"|"ancestor"; onStartReached?; holdPrependDuringGesture?; role? }
export const COMPOSER_RETURN: ReturnTable;   // form × hardware keyboard × modifier × composing -> "send"|"newline"|"ignore"
export function composerReturn(c: ReturnContext): "send" | "newline" | "ignore";
export function sheetLayerReducer(…); export function openRowReducer(…); export function noticeReducer(…); export function roving(…);
export function rowAccessibleName(text: (l: Label) => string, f: Formatter, title: Label, state?: StateEntry<string>, facts?: readonly Label[]): string;
// seams
export interface Preferences { scheme: Mode; reducedMotion: boolean; reducedTransparency: boolean; increasedContrast: boolean; pointer: PointerKind }
export interface PreferenceSource { get(): Preferences; subscribe(cb: (p: Preferences) => void): Cancel }
export interface ThemeChoice { readonly theme: string; readonly mode: Mode | "system" }
export interface PreferenceStore { load(): Promise<ThemeChoice | null>; save(c: ThemeChoice): Promise<void> }
export interface ViewportSource { subscribe(cb: (v: { height: number; keyboard: number; safe: Insets; corner: number }) => void): Cancel }
export interface MaterialHost { register(h: MaterialHandle, m: Material, priority: number): Cancel }
export interface FontSource { load(faces: readonly FontFace[]): Promise<void>; links?(faces: readonly FontFace[]): readonly string[] }
export interface ScrollMemory { get(key: string): number | undefined; set(key: string, offset: number): void }
export interface Highlighter { highlight(a: AnchorRef, ms: number): void; scrollTo(a: AnchorRef): void }
// ./testing/harness (types only; fake types from motion/testing, base/testing/clock and ./testing/<seam>)
export interface AccessibleNode { role: string | null; name: string; states: readonly string[]; actions: readonly string[]; children: readonly AccessibleNode[] }
export type PointerTrace = readonly { t: number; x: number; y: number; type: "down" | "move" | "up" | "cancel" }[];
export interface RenderedSpecimen { a11y(): AccessibleNode; attributes(part?: string): Readonly<Record<string, string>>;
  box(part?: string): { w: number; h: number }; press(part?: string): Promise<void>; key(k: string): Promise<void>;
  pointer(t: PointerTrace, part?: string): Promise<void>; outside(): Promise<void>; focused(): string | null;
  events(): readonly { name: string; payload?: unknown }[]; unmount(): void }
export interface HarnessContext { themeId: string; mode: Mode; form: Form; pointer: PointerKind;
  scheduler: ReturnType<typeof fakeScheduler>; viewport: FakeViewport; prefs: FakePreferenceSource;
  haptics: ReturnType<typeof recordingHaptics>; clock: ReturnType<typeof fakeClock>; formatter: Formatter;
  materials: FakeMaterialHost; scrollMemory: ScrollMemory }
export interface RendererHarness<R extends UiRegistry> { readonly platform: "web" | "native";
  render<P extends PrimitiveId>(id: P, props: PrimitiveProps<R>[P], ctx: HarnessContext): Promise<RenderedSpecimen>;
  renderStack(layers: readonly SheetProps[], ctx: HarnessContext): Promise<RenderedSpecimen> }
```
  `./specimens` exports SPECIMENS, typed against PrimitiveProps and covering every variant × state. `./catalogue` exports `catalogue(): CatalogueJson` for agents. `./testing` exports `preferenceStoreContract`, `preferenceSourceContract`, `viewportSourceContract`, `materialHostContract`, `fontSourceContract`, `scrollMemoryContract` and `highlighterContract`, each with a `describe<Seam>Conformance(make, api)`. The fakes are at `./testing/preference-store` (memoryPreferenceStore), `./testing/preference-source`, `./testing/viewport`, `./testing/material-host`, `./testing/font-source`, `./testing/scroll-memory` and `./testing/highlighter` (`recordingHighlighter(): Highlighter & { calls: readonly { op: "highlight"|"scrollTo"; anchor: AnchorRef; ms?: number }[] }`). `./testing/harness` holds the renderer-harness types only; each renderer publishes its own harness against them, so ui-contracts never imports theme.
- **Depends on**: tokens, icons, copy (types: Label, MessageRef, Formatter), base (Clock, Cancel; the fake clock type in `./testing/harness`), result (InvariantError), motion (`./testing/harness` types only). contract-kit is used only by `./testing`. guards (dev) for the catalogue snapshot test.
- **Injected seams**: UiRegistry. PreferenceSource, PreferenceStore, ViewportSource, MaterialHost, FontSource, ScrollMemory and Highlighter are owned here. Formatter comes from copy and Clock from base.
- **Conformance kit**: Type tests check that Variant, Size, State and every RecipeParams entry are closed literal unions, and that CONTRACTS, RECIPE_SCHEMAS and PrimitiveProps are total over PrimitiveId. Registry fixtures accept the legal row-action tables and reject each rule: an edge action that is not reversible, reversal "none" not behind commit "confirm", more than three actions per side, a consent action on a swipe, and duplicate state codes. Reducer fixtures and a COMPOSER_RETURN table fixture are included. SPECIMENS coverage is checked. RECIPE_CHANGES must cover every enum value removed between published versions. `highlighterContract` checks that highlight and scrollTo never throw on a detached or unknown AnchorRef, and that a repeated highlight restarts the timer on the injected clock. The catalogue snapshot test uses guards/snapshot as a dev dependency.
- **Lineage**:
  - mobile-code `core/src/design/{primitives,languages,row-actions,row-gestures}.ts`, `web/src/ui/{Sheet,ListRow,LiveText,Popover,Menu,KeyCap,Sash,Link}.tsx`, research docs 28, 62, 63, 68: kept are `as const satisfies` totality (primitives.ts:620, :753), the row-action table and edge rules, state tables, the LiveText rule (features never write role=status), Sheet's rank and kind, and the Composer Return table from doc 28. Fixed: primitives.ts imported product schemas and motion, and props were declared per DOM component. Primitives in real use outside ui/ (LiveText 47 imports, Popover 17, KeyCap 7, Menu 6, Sash 3, Link 3) are added.
  - nestfinder `packages/kit/src/catalogue.ts`: kept is a machine-readable catalogue tested for staleness, plus Stat. Fixed: the catalogue described a kit that pages could restyle.
  - timetracking `ProjectDot`, `StackedBar`, `StatTile`: data colours and stat tiles are kept. Fixed: hand-drawn hex is replaced by EntityColor on Tag, Avatar and Swatch.
- **Not included**: navigation tab bars (tabs covers document strips only). RadioGroup (no import outside ui/; covered by Row lead "select"). SplitKey (one use; it is a Button with a menu). Chart primitives (no consumer; theme exposes series tokens). Product speakers (they come from the registry). A Formatter or Clock definition (copy and base own them).

### theme

- **What it is**: The design language as one versioned JSON `ThemeDocument`. It holds token seeds, form overrides, per-surface materials, a brand block, icon stroke, a recipe table that is total over primitives, and vocabulary picks. Committed files and CI parse strictly. Stored or server-sent documents parse leniently: retired values are replaced by their named replacement, and every replacement is reported. `defineTheme` is a typed wrapper for documents written as TypeScript literals. The root is neutral data and checks. Projections live in `./web` and `./native`.
- **Public surface** (`.`, `./web`, `./native` and `./testing` are all neutral):
```ts
export interface ThemeDocument<Id extends string = string> {
  readonly version: number; readonly id: Id; readonly label: string; readonly parent?: string; readonly note?: string;
  readonly defaultMode: Mode | "system"; readonly brand?: { name: string; initial: string; gradient?: readonly [Hex, Hex] };
  readonly tokens: TokenSeeds; readonly form: Readonly<Record<Form, FormOverrides>>;          // phone: {} is explicit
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
export interface Parsed<Id extends string> { theme: Theme<Id>; issues: readonly ThemeIssue[]; replaced: readonly { path: string; from: string; to: string }[] }
export function migrateTheme(doc: unknown): Result<{ doc: unknown; applied: readonly number[] }, ThemeFailure>;
export function parseTheme(doc: unknown, mode: "strict" | "lenient"): Result<Parsed<string>, ThemeFailure>;
  // strict: any issue fails. lenient: named replacements applied and reported, contrast misses reported in issues
export function checkTheme(doc: unknown): readonly ThemeIssue[];
export function defineTheme<const Id extends string>(doc: ThemeDocument<Id>): Theme<Id>;   // strict; InvariantError on issues
export function themeSet<const T extends readonly Theme[]>(...t: T): ThemeSet<T[number]["id"]>; // add(theme) for runtime docs
export function resolveTheme(t: Theme, mode: Mode, form: Form, prefs?: Pick<Preferences,"reducedTransparency"|"increasedContrast">): ResolvedTheme;
// ./web
export const LAYER_ORDER: "@layer ui.reset, ui.tokens, ui.base, ui.recipes, ui.states, ui.content, app;";
export function projectWeb(t: Theme, o?: { scope?: ":root" | ":host" }): { readonly css: string };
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
- **Depends on**: tokens, icons, ui-contracts, result. contract-kit is used only by `./testing`. guards (dev, own tests only).
- **Injected seams**: none at run time. The person's choice persists through PreferenceStore. Runtime documents arrive from the app and go through `parseTheme(doc, "lenient")`.
- **Conformance kit**: `themeContract` strictly parses each document and, for each mode × form, checks the contrast floor table, text on frost over SAMPLE_BACKDROPS, ΔE distance between series colours, field text of at least 16 px on the web, concentric radii, and inert picks. It passes each projection (projectWeb css, projectNative JSON per theme × mode × form) to the suite's snapshot callback when one is given. The snapshot callers are theme's own tests and apps; each passes a callback that calls guards/snapshot compareSnapshot from its own tests. Migration fixtures turn every historical version into the current one. A lenient fixture loads a retired value and reports its replacement.
- **Lineage**:
  - mobile-code `core/src/design/{languages,presets,project,committed}.ts`, `web/src/ui/skins/*/skin.css`, `web/src/theme/design-theme.ts`, `web/design-theme-plugin.ts`: kept are the total recipe record, vocabulary with factFace, persisted ids, the first-paint boot script, `[data-form=desktop]` values, and a switch inside startViewTransition. Fixed: a language was spread over option ids, a separate desktop selection and a hand-written skin.css.
  - nestfinder `packages/theme/src/{schema,candidates,selection}.ts`: versioning with parent and note, and frost parameters, are kept. Fixed: glass had no fallback.
- **Not included**: per-theme CSS or components. An implicit `extends` merge (it would bring back fallbacks). Foreign-format exporters (project code over ResolvedTheme). Logo artwork (an asset the app gives its shell). A palette for a data-visualisation package (none until a consumer exists).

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
  readonly allowImports?: readonly string[]; readonly registryModule?: string }
export function uiRules(profile: UiProfile, o: UiGuardOptions): readonly Rule[];         // guards Rule, reasons = UI_LEDGER_REASONS
export const uiPlants: Readonly<Record<UiRuleId, SourceFile>>;                            // anti-vacuity plants; no-literal-copy plants <Button>Save</Button>
export const eslintPlugin: { meta: { name: string }; rules: Readonly<Record<UiRuleId, unknown>>;   // includes "no-literal-copy"
  configs: { app(o: UiGuardOptions): unknown; renderer: unknown } };
// ./stylelint
export type StyleRuleId = "contract-selectors-only" | "token-values-only" | "placement-only" | "layer-required";
export const stylelintPlugins: readonly unknown[];
export const styleRules: (profile: UiProfile) => readonly Rule[];                        // the same checks for runGuard
```
- **Depends on**: ui-contracts (primitive ids), guards (Rule, runGuard, scanSources, LedgerRow, @babel/parser), dev-config. postcss is a dependency and stylelint an optional peer.
- **Injected seams**: contentScopes (globs where intrinsic elements are legal, such as a map canvas), registryModule, and the project's ledger file, read by guards.
- **Conformance kit**: guards/testing `expectCaught` for each rule's plant, plus a passing and a failing snippet per rule. For no-literal-copy, `<Button label={labels.save} />` and `<Row title={{ data: item.name }} />` pass, and `<Button>Save</Button>` and `<Row title={{ data: "Inbox" }} />` fail. A self-scan holds the renderers to the renderer profile. Ledger behaviour (shrink-only, due, transient) is guards' and is tested there.
- **Lineage**:
  - mobile-code `web/test/{ui-control-guard,ui-style-guard,ui-surface-guard,input-zoom-guard}.test.ts`, `helpers/ui-guard-scan.ts`, `ui-guard-ledger.ts`: kept are raw controls only in the UI layer, placement-only consumer CSS, no look literals, ledgers with due waves, and no style props. Fixed: these were project-specific Babel scanners inside vitest.
  - nestfinder `apps/agent/src/page-check.ts`: kept is checking agent-written files in memory with a transient result. Fixed: it was product code; the page check now calls guards' `scanSources` with `uiRules("app", …)`.
- **Not included**: autofixers that rewrite markup into primitives (migration is judgement work, and the ledger tracks it). A neutral profile and no-platform-globals (owned by dev-config).

### ui-conformance

- **What it is**: The kit every renderer and every theme set must pass. Its suites are contract-kit contracts that run on vitest only, because they need a browser or a React Native test runtime. Cases cover reachable contract states, events, role and name, an accessibility tree equal across themes, hit boxes of at least HIT_MIN, keyboard behaviour, the sheet-layer cases from mobile-code doc 68, virtual-list anchoring and replay of the kernel's pointer traces. Each renderer publishes its harness at ./testing/harness, typed by ui-contracts, so no runtime package imports this tooling package.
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
- **Injected seams**: RendererHarness, typed in ui-contracts `./testing/harness` and published by each renderer (web: ui-web `./testing/harness` webHarness, Testing Library in vitest browser mode on WebKit and Chromium; native: ui-native `./testing/harness` nativeHarness, RN Testing Library).
- **Conformance kit**: this package is the kit. It tests itself with a minimal reference harness over a fake renderer.
- **Lineage**:
  - mobile-code `web/test/language-parity.test.tsx`, `web/src/ui/specimens.ts`, `ListRow.swipe-commit/rest.test.tsx`, `Sheet.release.test.tsx`, research doc 68, `web/src/chat/thread/Thread.tsx` (#586 prepend anchor, repin, initial bottom): kept are accessibility parity across languages, specimens for every state, the swipe and sheet pins, and the anchoring behaviours. Fixed: these were tied to React DOM and the app's files, and doc 68's list was prose. They are now cases that a second renderer or a later dialog-library swap must pass.
- **Not included**: pixel diffing between web and native (fixtures pin behaviour; visual review uses the specimen grid). End-to-end suites. Fakes of its own (base, motion and ui-contracts own them).

### ui-web

- **What it is**: The React DOM renderer. `createUi(registry)` returns components that satisfy `PrimitiveComponents<R>`. One plain-CSS system in declared cascade layers styles them. Selectors key only on `.ui-*` classes and contract `data-*` attributes, and values read only `--ui-*` tokens. Radix sits under Sheet, Menu and Popover. The virtualiser is @tanstack/react-virtual with use-stick-to-bottom. Gestures run the motion kernel through pointer events and Web Animations. Labels are rendered through copy's `useLabel`, and the default Formatter is copy's `createFormatter`.
- **Public surface** (all browser, except `./vite`, which is node):
```ts
export interface UiProviderProps { themes: ThemeSet<string>; preferences: PreferenceStore; form: Form;   // form from the shell
  viewport?: ViewportSource; prefs?: PreferenceSource; haptics?: Haptics; scheduler?: FrameScheduler; materials?: MaterialHost;
  formatter?: Formatter; clock?: Clock; fonts?: FontSource; keyboard?: KeyboardSlot; scrollMemory?: ScrollMemory; children: ReactNode }
export function createUi<const R extends UiRegistry>(registry: R): PrimitiveComponents<R> & {
  UiProvider(p: UiProviderProps): JSX.Element;
  useThemeChoice(): { choice: ThemeChoice; set(c: Partial<ThemeChoice>): void };   // swaps inside startViewTransition
  useAnchor(): [ref: (el: HTMLElement | null) => void, anchor: AnchorRef];
  useAnchorActions(): Highlighter;   // ui-contracts seam; sets the "highlight" state
  useNotices(): { show(n: NoticeInput): void };
};
// defaults: visualViewport ViewportSource (keyboard, safe areas, device corner), matchMedia PreferenceSource, rAF scheduler,
// navigator.vibrate haptics, copy createFormatter, base systemClock, device createKeyboardSlot, frost-only MaterialHost
// (solid under reduced transparency or increased contrast), in-memory ScrollMemory
// ./markdown (streamdown + shiki theme from tokens)  ./terminal (xterm 6 + WebGL)  ./editor (CodeMirror 6)
// ./vite  themePlugin({ themes }): LAYER_ORDER before every stylesheet link, firstPaint CSS and boot script
// ./catalog  the /catalog route rendered from SPECIMENS for every theme × mode × form   ./styles.css
// ./testing/harness
export function webHarness<R extends UiRegistry>(o: { registry: R; themes: ThemeSet<string> }): RendererHarness<R>;
```
- **Depends on**: theme (`./web`), tokens, ui-contracts, motion, icons, copy (`./react`, createFormatter), device (KeyboardSlot, display mode), base (systemClock), ui-conformance (dev), contract-kit (dev; vitestApi for its own conformance tests). Peers: react 19 and react-dom 19; @testing-library/react is an optional peer, used only by `./testing/harness`. Dependencies: @radix-ui/react-dialog 1.1.16, @radix-ui/react-popover, @radix-ui/react-dropdown-menu, @floating-ui/react-dom (Peek), @tanstack/react-virtual, use-stick-to-bottom, and shiki, streamdown, @xterm/xterm and codemirror, each in its own subpath only.
- **Injected seams**: UiRegistry, PreferenceStore, Form, and every seam in UiProviderProps (each has a default).
- **Conformance kit**: ui-web's tests run describeRendererConformance(() => webHarness(...), vitestApi, o) on WebKit and Chromium, with ui-conformance and contract-kit (for vitestApi) as dev dependencies. Components are declared `satisfies PrimitiveComponents<R>`. PostCSS AST tests check four things: selectors use only `.ui-*` plus contract attributes, values are `var(--ui-*)` or calc of them, each recipe value has exactly one rule, and every rule is in a declared layer. A build-output test checks that `./vite` puts LAYER_ORDER before every stylesheet link, including lazy chunks. The case "request card and proposal for one requestKey" runs in chat-ui's suite on these primitives.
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
//          bin keel-studio: new <id> --from rounded|ledger --out themes/<id>.json ; open themes/*.json [--registry …] [--port …]
// ./testing  themeStoreContract, describeThemeStoreConformance(make, api)   ./testing/theme-store  memoryThemeStore()
```
- **Depends on**: theme, tokens, ui-contracts, ui-web (`./catalog`), copy (Label), base, result, file-store (`./node` only). contract-kit is used only by `./testing`. vite is used by the CLI host only.
- **Injected seams**: ThemeStore, PreviewFrame[], PickAggregator (optional), Clock.
- **Conformance kit**: `themeStoreContract` covers the round trip, a strict parse on save, a lenient parse on load and ordered history. Every preset's scaffold passes `themeContract`.
- **Lineage**:
  - nestfinder `apps/studio/src` (Knobs, ContrastReport, CandidateRail, History), `vite-plugins/studio-store.ts`: kept are knobs, the contrast report, history and JSON persistence. Fixed: it picked a palette only.
  - mobile-code `web/src/design-studio/route.ts`: kept is the studio as an in-app route. Fixed: it was bound to one app's registry.
- **Not included**: editing TypeScript theme source (documents are JSON). AI theme generation inside the studio (agents write documents against THEME_JSON_SCHEMA). Storybook.

### ui-native

- **What it is**: The React Native renderer. `createUi(registry)` returns components that satisfy the same `PrimitiveComponents<R>`, tiers 0 and 1 first. They are styled with StyleSheet values derived from `projectNative` through context, so there is no second theme source. Gestures run the same kernel through Gesture Handler 3 and Reanimated 4. Content modules are Expo DOM components that wrap ui-web's subpaths. It is built when the first native consumer moves.
- **Public surface** (`.`, `./markdown`, `./code`, `./terminal`, `./testing/harness`: react-native):
```ts
export interface NativeUiProviderProps { themes: ThemeSet<string>; preferences: PreferenceStore; form: Form;
  prefs?: PreferenceSource;      // default: Appearance + AccessibilityInfo
  haptics?: Haptics;             // default: expo-haptics
  viewport?: ViewportSource;     // default: keyboard events + safe-area insets
  formatter?: Formatter; clock?: Clock; fonts?: FontSource; keyboard?: KeyboardSlot; scrollMemory?: ScrollMemory; children: ReactNode }
export function createUi<const R extends UiRegistry>(registry: R): Pick<PrimitiveComponents<R>, Tier01<R>> & {
  UiProvider(p: NativeUiProviderProps): JSX.Element;
  useThemeChoice(): { choice: ThemeChoice; set(c: Partial<ThemeChoice>): void };
  useResolvedTheme(): NativeTheme;
  useAnchor(): [ref: RefObject<View | null>, anchor: AnchorRef];
};
export function createFrameScheduler(): FrameScheduler;   // Reanimated frame callback
// VirtualList: FlashList v2 (anchor end via maintainVisibleContentPosition); frost -> expo-blur, solid under reduced transparency
// ./markdown ./code ./terminal: "use dom" wrappers over ui-web subpaths, serialisable props only
// ./testing/harness
export function nativeHarness<R extends UiRegistry>(o: { registry: R; themes: ThemeSet<string> }): RendererHarness<R>;
```
- **Depends on**: theme (`./native`), tokens, ui-contracts, motion, icons, copy, device, base, ui-web (imported by the "use dom" wrappers in `./markdown`, `./code` and `./terminal`), ui-conformance (dev), contract-kit (dev; vitestApi for its own conformance tests). Peers: react-native ≥ 0.88 and expo; @testing-library/react-native is an optional peer, used only by `./testing/harness`. Dependencies: react-native-reanimated 4, react-native-gesture-handler 3, react-native-svg, @shopify/flash-list 2, expo-blur, expo-haptics.
- **Injected seams**: UiRegistry, PreferenceStore, Form, and every seam in NativeUiProviderProps.
- **Conformance kit**: ui-native's tests run describeRendererConformance(make, vitestApi, o) with `make = () => nativeHarness(...)` for every exported primitive, with ui-conformance and contract-kit (for vitestApi) as dev dependencies. TRACES replay through a fake Gesture Handler. On-device checks follow N1 to N3.
- **Lineage**:
  - mobile-code `core/src/design/native-tokens.ts`, research doc 62 D7: kept is "a native app implements the same contracts and passes the same fixtures". Fixed: that promise had no harness and no shared props type.
- **Not included**: Uniwind or NativeWind as the style engine (a second theme source). Unistyles 3 (only if N2 fails). Editor, Sash, Tabs and Key on native (no native consumer).

## Vocabulary shared with other domains

**Defined here for others.**
- tokens: Hex, Mode, Oklch, ColorRole, StatusTone, ShapeRole, TextRole, SpaceStep, Duration, DurationScale, Density, Material, MaterialSurface, FontFace, TokenSeeds, Tokens, parseHex, legibleOn.
- motion: SpringParams, PressKind, the calibration table, FrameScheduler, Haptics, HapticKind.
- icons: IconGlyph, IconSet, defineIcons, IconStroke, BaseIconId, iconDrawing (IconDrawing, IconPaint) and iconSvg.
- ui-contracts: Form, FORMS, PointerKind, HIT_MIN, PrimitiveId, CONTENT_IDS, Variant/Size/State, PrimitiveProps, PrimitiveComponents, PageProps, AnchorRef, EntityColor, RecipeParams, RECIPE_CHANGES, UiRegistry, RowAction, RowKindSpec, StateEntry, SpeakerSpec, SpeakerOf, IconOf, COMPOSER_RETURN, the seams Preferences, PreferenceSource, PreferenceStore, ThemeChoice, ViewportSource, MaterialHost, FontSource, ScrollMemory and Highlighter, and the harness types at `./testing/harness`: AccessibleNode, PointerTrace, RenderedSpecimen, HarnessContext and RendererHarness.
- theme: ThemeDocument, Theme, ThemeSet, ResolvedTheme (the input for any exporter, including mail), ThemeIssue, ThemeFailures, THEME_JSON_SCHEMA, LAYER_ORDER, firstPaint, ThemeSuite.
- ui-conformance: rendererContract, RendererSuiteOptions, TRACES, createHarnessFakes. ui-web: webHarness. ui-native: nativeHarness. theme-studio: ThemeStore, PreviewFrame, PickAggregator.
- Persisted strings: theme ids, primitive ids and recipe values. On the web: CSS custom properties `--ui-*`, root attributes `data-theme`, `data-mode`, `data-form` and `data-pointer`, and recipe attributes `data-<param>`.

**Consumers.** device takes Form and ViewportSource. app-shell passes Form to UiProvider; app-shell's sessionScrollMemory implements ui-contracts' ScrollMemory (get, set) for Page `restoreKey`; and app-shell composes Page, Bar, Drawer, Sheet, Peek, Sash, Tabs and Segmented under ui-guard's app profile. chat-ui composes VirtualList, Message, Code, `./markdown`, Decision and Composer. It relies on COMPOSER_RETURN, and it renders request_open and ask.posted through one RequestCard. chat-ui's suite types its harness with ui-contracts' RendererHarness, and chat-ui's and app-shell's renderer cases run on ui-web `./testing/harness` as a dev dependency. agent-view consumes ui-contracts' Highlighter, which ui-web's `useAnchorActions` returns, through the "highlight" contract state. Servers call theme/web `firstPaint` for theme documents they load at run time. nestfinder's agent consumes `ui-contracts/catalogue` and THEME_JSON_SCHEMA and accepts a page only when guards' `scanSources` with ui-guard's rules is clean and not transient.

**Imported from other domains.** From copy: Label, MessageRef, Formatter, createFormatter and `./react` useLabel. copy also owns the Formatter contract. From base: Clock, Cancel, systemClock, and the fake clock at base/testing/clock. From result: Result, defineFailures, InvariantError. From contract-kit: Contract, defineContract, runContract, TestApi, VitestApi, vitestApi (ui-web and ui-native take vitestApi as a dev dependency). From device: KeyboardSlot and createKeyboardSlot, FORM_BREAKPOINT_PX, display mode. From guards (dev only): compareSnapshot in ui-contracts' and theme's own tests, and Rule, runGuard, scanSources and LedgerRow in ui-guard (tooling). From dev-config: the base oxlint (including oxlint-neutral), tsconfig and Biome presets. From file-store: writeFileAtomic. From drivers: measure-harness, ios-device and drive sessions, for on-device measurement.

**Release rule.** Adding a primitive or a required recipe param is a major release of ui-contracts and theme. It ships in one changeset together with the RECIPE_CHANGES entry, the preset update and the migration.

## Measurements before choices are final

Every measurement runs as an installed PWA on a current iPhone (current iOS 26.x), driven by measure-harness on ios-device. Safari Web Inspector is attached over USB, and rAF timestamps and PerformanceObserver entries are logged. Each number is recorded with its method, iOS version and confidence. Simulator numbers do not count. Each calibration value is labelled measured or tuned by eye.

- **M1 baseline.** Run mobile-code's current transcript, composer, swipe list and sheet, then the same screens rebuilt from ui-web's first cut. Measured: scroll momentum and rubber band, bottom-bar and home-indicator behaviour, anchoring drift in px while tokens stream into a 2,000-row transcript, prepend drift during history paging, keyboard-tracking lag in frames including the standalone viewport-shrink bug, and 120 Hz frame pacing for swipe commit and sheet settle. To pass, every metric is within one frame, anchoring and prepend drift are 0 px, and the TRACES reproduce the 10 pt lock, the 62% arm and the 1,000 px/s fling. virtua runs through the same anchoring cases. If it matches with less code, it replaces the TanStack and use-stick-to-bottom pair.
- **M2 theme switch.** Swap CSS variables and `data-theme` inside startViewTransition between two structurally different themes, with the transcript mounted. Budget: one 100 ms frame.
- **M3 material legibility.** Sample on-device contrast of text on frost bars over busy, light, dark and saturated content. The results set SAMPLE_BACKDROPS and the floor in themeContract. Until then, the floor is tuned by eye.
- **M4 first-chunk budget.** The baseline is mobile-code's main chunk, 1,371,305 B with gzip -9 (all JS 2,905,199 B). Record galley on ui-web with `./markdown`, `./terminal` and `./editor` lazy. mobile-code must show no growth after adoption.
- **M5 lazy layer order.** The `./vite` build-output test plus one on-device check confirm that styles from lazy chunks keep their layer rank.
- **N1 native gestures.** When ui-native starts, replay TRACES through Gesture Handler 3 and Reanimated 4 on the device, and check VoiceOver parity for Row and Sheet and FlashList v2 anchoring while streaming.
- **N2 native theme switch.** Measure the re-render cost of context-derived StyleSheet against the 100 ms budget. A failure moves ui-native to Unistyles 3.
- **N3 Expo DOM components.** Measure WebView start time, memory and keystroke-to-echo latency for `./terminal` and `./markdown`.
- Re-run M1 on every major iOS release, because Safari changes can invalidate measured rules.

## Decisions

- **Rendering stack.** keel has a neutral core (tokens, motion, icons, ui-contracts, theme, ui-conformance, ui-guard), the React DOM renderer ui-web first and the React Native renderer ui-native later, both held to one conformance kit. React Native Web is not the web renderer, and no comparison spike against it is run. M1 remains as the baseline that ui-web's first cut must meet.
- **Web apps that render a React Native library on the web.** Such apps move to ui-web after ui-native's first cut. Until then they adopt theme documents and tokens, which ends hand-kept theme-variable parity at once.
