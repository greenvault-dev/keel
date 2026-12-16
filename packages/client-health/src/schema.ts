import { FORMS, type Form } from "@keel-kit/ui-contracts";
import { z } from "zod";
export const REPORT_KINDS = ["error", "stall", "unclean_exit", "invariant", "user"] as const;
export const ERROR_SOURCES = [
  "window-error",
  "unhandled-rejection",
  "render-uncaught",
  "render-caught",
] as const;
export const PLATFORM_BREADCRUMBS = [
  "boot",
  "route",
  "error",
  "visibility",
  "online",
  "pageshow",
] as const;
export const LIMITS = {
  breadcrumbs: 200,
  frames: 12,
  detailKeys: 12,
  note: 2000,
  reportBytes: 40960,
} as const;
export type ErrorSource = (typeof ERROR_SOURCES)[number];
export type PlatformBreadcrumb = (typeof PLATFORM_BREADCRUMBS)[number];
export type HealthValue = number | boolean | string;
export interface Device {
  ua: string;
  viewportW: number;
  viewportH: number;
  dpr: number;
  standalone: boolean;
  form: Form;
  reducedMotion: boolean;
}
export interface Invariant {
  code: string;
  check(): boolean | Promise<boolean>;
  repair?(): void | Promise<void>;
}
export interface HealthSpec<B extends string> {
  breadcrumbs: readonly B[];
  invariants: readonly Invariant[];
  codes?: readonly string[];
  knownMessages?: readonly [RegExp, string][];
}
export function defineHealth<const B extends string>(
  s: HealthSpec<B>,
): HealthSpec<B | PlatformBreadcrumb> {
  return { ...s, breadcrumbs: [...new Set([...PLATFORM_BREADCRUMBS, ...s.breadcrumbs])] };
}
const token = z.string().regex(/^[A-Za-z0-9_.:-]{0,32}$/u);
const value = z.union([z.boolean(), z.number(), token]);
const detail = z
  .record(token.min(1), value)
  .refine((d) => Object.keys(d).length <= LIMITS.detailKeys);
export function sanitize(data: Record<string, unknown> = {}): Record<string, HealthValue> {
  return Object.fromEntries(
    Object.entries(data)
      .filter(
        ([k, v]) =>
          k && k !== "__proto__" && token.safeParse(k).success && value.safeParse(v).success,
      )
      .slice(0, LIMITS.detailKeys)
      .map(([k, v]) => [k, value.parse(v)]),
  );
}
const frame = /^[\w.$-]{1,80}@[\w.-]{1,100}:\d{1,10}$/u;
/** Only complete stack lines. V8's first line is an unrestricted message. */
export function reduceStack(stack: unknown, maxFrames: number = LIMITS.frames): string[] {
  if (typeof stack !== "string") return [];
  const result: string[] = [];
  const lines = stack.split("\n");
  for (const [index, line] of lines.entries()) {
    if (result.length >= Math.min(maxFrames, LIMITS.frames)) break;
    const m =
      (index > 0
        ? /^\s+at (?:async )?(?:([\w.$-]+) \()?([^()\s]+):([0-9]+):[0-9]+\)?$/u.exec(line)
        : null) ?? /^([\w.$-]*)@((?:https?:\/\/|file:\/\/\/|\/)[^\s]+):(\d+):\d+$/u.exec(line);
    if (!m) continue;
    const file = m[2]?.split(/[?#]/u)[0]?.split(/[\\/]/u).at(-1);
    if (!file) continue;
    const f = (m[1] || "anonymous") + "@" + file + ":" + m[3];
    if (frame.test(f)) result.push(f);
  }
  return result;
}
export interface Breadcrumb<B extends string> {
  at: number;
  name: B;
  data: Record<string, HealthValue>;
}
export interface ClientReport<B extends string = string> {
  at: number;
  kind: (typeof REPORT_KINDS)[number];
  code: string;
  source?: ErrorSource;
  frames?: string[];
  device: Device;
  build: string | null;
  detail: Record<string, HealthValue>;
  breadcrumbs: Breadcrumb<B>[];
  note?: string;
}
export function signature(r: ClientReport): string {
  return [r.kind, r.code, r.frames?.[0] ?? ""].join("/");
}
const errors = [
  "Error",
  "TypeError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "URIError",
  "EvalError",
  "AggregateError",
];
export function errorCode(spec: HealthSpec<string>, error: Error): string {
  for (const [pattern, code] of spec.knownMessages ?? [])
    if (new RegExp(pattern.source, pattern.flags).test(error.message)) return code;
  return errors.includes(error.name) ? error.name : "Error";
}
export function reportSchema<B extends string>(s: HealthSpec<B>): z.ZodType<ClientReport<B>> {
  const codes: Record<ClientReport["kind"], readonly string[]> = {
    error: [...errors, ...(s.knownMessages ?? []).map(([, c]) => c)],
    stall: ["beat", "render"],
    unclean_exit: ["stale"],
    invariant: s.invariants.map((i) => i.code),
    user: ["problem", ...(s.codes ?? [])],
  };
  const at = z.number().nonnegative();
  const device = z.strictObject({
    ua: z.string().max(512),
    viewportW: at,
    viewportH: at,
    dpr: at,
    standalone: z.boolean(),
    form: z.enum(FORMS),
    reducedMotion: z.boolean(),
  });
  return z
    .strictObject({
      at,
      kind: z.enum(REPORT_KINDS),
      code: token.min(1),
      source: z.enum(ERROR_SOURCES).exactOptional(),
      frames: z.array(z.string().regex(frame)).max(LIMITS.frames).exactOptional(),
      device,
      build: z
        .string()
        .regex(/^[\w.-]{1,128}$/u)
        .nullable(),
      detail,
      breadcrumbs: z
        .array(z.strictObject({ at, name: z.enum(s.breadcrumbs), data: detail }))
        .max(LIMITS.breadcrumbs),
      note: z.string().max(LIMITS.note).exactOptional(),
    })
    .refine(
      (r) =>
        codes[r.kind].includes(r.code) &&
        (r.kind === "user" || r.note === undefined) &&
        (r.kind === "error" ? !!r.source && !!r.frames : !r.source && !r.frames),
    )
    .refine((r) => new TextEncoder().encode(JSON.stringify(r)).length <= LIMITS.reportBytes);
}
