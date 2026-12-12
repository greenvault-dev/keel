// The closed vocabularies of the interaction contract: targets, verbs, units, locators, conditions,
// owner reasons, resource types, exit codes and default timeouts.

/** The four targets a Driver can drive. */
export const TARGET_KINDS = ["web", "ios-sim", "ios-device", "android"] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];

/** The one verb set every target shares. There is no sleep verb. */
export const VERBS = [
  "open",
  "tap",
  "drag",
  "pinch",
  "type",
  "key",
  "scroll",
  "wait",
  "shot",
  "tree",
  "measure",
  "logs",
  "requests",
  "eval",
  "trace",
] as const;
export type Verb = (typeof VERBS)[number];

/** `css` is page coordinates, `pt` is screen points. */
export const POINT_UNITS = ["css", "pt"] as const;
export type PointUnit = (typeof POINT_UNITS)[number];

/** A coordinate always carries its unit: a fixed screen offset is a unit confusion. */
export interface Point {
  readonly unit: PointUnit;
  readonly x: number;
  readonly y: number;
}

/**
 * The units each target understands. Where both exist (web content in the simulator), a bare `X,Y` is a
 * USAGE failure; where one exists, a bare `X,Y` takes it.
 */
export const UNITS_BY_TARGET: Readonly<Record<TargetKind, readonly PointUnit[]>> = {
  web: ["css"],
  "ios-sim": ["css", "pt"],
  "ios-device": ["pt"],
  android: ["pt"],
};

export type Locator =
  | { readonly by: "css"; readonly selector: string }
  | { readonly by: "role"; readonly role: string; readonly name?: string }
  | { readonly by: "text"; readonly text: string; readonly exact?: boolean }
  | { readonly by: "label"; readonly label: string }
  | { readonly by: "id"; readonly id: string }
  | { readonly by: "point"; readonly at: Point };

export type Condition =
  | { readonly kind: "visible" | "hidden"; readonly at: Locator }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "url"; readonly pattern: string }
  | { readonly kind: "js"; readonly expr: string }
  | { readonly kind: "frontmost"; readonly app: string }
  | { readonly kind: "keyboard"; readonly up: boolean }
  | { readonly kind: "quiet"; readonly quietMs: number };

/** Why a run stopped for the owner. Reported at once with exit 10, never waited out. */
export const NEEDS_OWNER_REASONS = [
  "device-locked",
  "automation-passcode",
  "trust-prompt",
  "developer-mode-off",
  "signing-needs-desktop",
  "sudo-required",
  "consent-required",
  "unknown-device-prompt",
] as const;
export type NeedsOwnerReason = (typeof NEEDS_OWNER_REASONS)[number];

/** Machine-wide shared resources, claimed with holder records. */
export const RESOURCE_TYPES: readonly ["sim", "runner", "android-device"] = [
  "sim",
  "runner",
  "android-device",
];
export type ResourceType = (typeof RESOURCE_TYPES)[number];

/** Process exit codes. 8 and 9 are left free so owner states stand apart. */
export const EXIT: {
  readonly ok: 0;
  readonly failed: 1;
  readonly usage: 2;
  readonly missing: 3;
  readonly unreachable: 4;
  readonly timeout: 5;
  readonly busy: 6;
  readonly unsupported: 7;
  readonly owner: 10;
} = {
  ok: 0,
  failed: 1,
  usage: 2,
  missing: 3,
  unreachable: 4,
  timeout: 5,
  busy: 6,
  unsupported: 7,
  owner: 10,
};
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

/** Stated defaults: 10 s web and simulator, 15 s device targets, 60 s server start, 120 s runner start. */
export const DEFAULT_TIMEOUT_MS: Readonly<Record<TargetKind | "server" | "runner", number>> = {
  web: 10_000,
  "ios-sim": 10_000,
  "ios-device": 15_000,
  android: 15_000,
  server: 60_000,
  runner: 120_000,
};

/** The environment variable that names the scratch directory for artifacts. */
export const SCRATCH_ENV = "KEEL_DRIVE_SCRATCH";
