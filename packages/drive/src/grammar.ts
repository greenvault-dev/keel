// The step grammar: locators, points and conditions as written on a command line, and back. Every
// refusal is USAGE and its hint names the valid forms.
import { assertNever, err, ok, type Result } from "@keel-kit/result";
import { type DriveFailure, DriveFailures } from "./failures.ts";
import {
  type Condition,
  type Locator,
  type Point,
  type PointUnit,
  type TargetKind,
  UNITS_BY_TARGET,
} from "./model.ts";

/** The written locator forms, as hints show them. */
export const LOCATOR_FORMS: readonly string[] = [
  "css=SELECTOR",
  "role=ROLE",
  "role=ROLE:NAME",
  "text=TEXT (contains)",
  "text-is=TEXT (exact)",
  "label=LABEL",
  "id=ID",
  "css:X,Y (page coordinates)",
  "pt:X,Y (screen points)",
];

/** The written condition forms, as hints show them. */
export const CONDITION_FORMS: readonly string[] = [
  "visible=LOCATOR",
  "hidden=LOCATOR",
  "text=TEXT",
  "url=PATTERN (* matches anything; without * a substring)",
  "js=EXPR",
  "frontmost=APP",
  "keyboard=up",
  "keyboard=down",
  "quiet=MS",
];

/**
 * How a bare `X,Y` is read. `requireUnit` refuses it, as wherever both units exist; otherwise it takes
 * `unit` (default css).
 */
export interface LocatorOptions {
  readonly requireUnit?: boolean;
  readonly unit?: PointUnit;
}

/** The locator options for a target: a bare point is refused where both units exist, else takes the one. */
export function locatorOptionsFor(kind: TargetKind): LocatorOptions {
  const units = UNITS_BY_TARGET[kind];
  const [first] = units;
  return first === undefined || units.length > 1
    ? { requireUnit: true }
    : { requireUnit: false, unit: first };
}

/** A decimal number, with an exponent as JavaScript writes very large and very small ones (`1e+21`). */
const NUMBER = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const ROLE = /^[A-Za-z][A-Za-z0-9_-]*$/;
const WHOLE = /^\d+$/;

function usage(what: string, s: string, why: string, forms: readonly string[]): DriveFailure {
  return DriveFailures.make("USAGE", `cannot read ${what} "${s}": ${why}`, {
    hint: `${what} forms: ${forms.join(", ")}`,
  });
}

const POINT_FORMS: readonly string[] = ["css:X,Y (page coordinates)", "pt:X,Y (screen points)"];

function coordinates(s: string): { x: number; y: number } | undefined {
  const comma = s.indexOf(",");
  if (comma < 0) return undefined;
  const xs = s.slice(0, comma);
  const ys = s.slice(comma + 1);
  if (!NUMBER.test(xs) || !NUMBER.test(ys)) return undefined;
  const x = Number(xs);
  const y = Number(ys);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined;
}

function isBarePoint(s: string): boolean {
  return /^-?\d/.test(s);
}

function isUnitPoint(s: string): boolean {
  return s.startsWith("css:") || s.startsWith("pt:");
}

/** Reads a point; refusals name `what` and its forms. */
function readPoint(
  s: string,
  o: LocatorOptions | undefined,
  what: string,
  forms: readonly string[],
): Result<Point, DriveFailure> {
  const colon = s.indexOf(":");
  if (colon >= 0) {
    const unit = s.slice(0, colon);
    if (unit !== "css" && unit !== "pt") {
      return err(usage(what, s, `unknown unit "${unit}"`, forms));
    }
    const rest = s.slice(colon + 1);
    const c = coordinates(rest);
    if (c === undefined) {
      // Text that does not start like a number reads as a selector written with the wrong mark.
      const why =
        unit === "css" && !isBarePoint(rest)
          ? "css: takes X,Y; a selector is written css=SELECTOR"
          : `${unit}: takes two finite numbers X,Y, such as ${unit}:10,20 or ${unit}:1.5,2e3`;
      return err(usage(what, s, why, forms));
    }
    return ok({ unit, ...c });
  }
  const c = coordinates(s);
  if (c === undefined) return err(usage(what, s, "expected X,Y with a unit", forms));
  if (o?.requireUnit === true) {
    return err(
      DriveFailures.make("USAGE", `a bare point "${s}" is ambiguous here: both css and pt exist`, {
        hint: "write css:X,Y for page coordinates or pt:X,Y for screen points",
      }),
    );
  }
  return ok({ unit: o?.unit ?? "css", ...c });
}

/** Reads `css:X,Y`, `pt:X,Y` or a bare `X,Y` (see LocatorOptions). */
export function parsePoint(s: string, o?: LocatorOptions): Result<Point, DriveFailure> {
  return readPoint(s, o, "point", POINT_FORMS);
}

/** A coordinate as parsePoint reads it back: JavaScript's own spelling, with -0 kept. */
function formatNumber(n: number): string {
  return Object.is(n, -0) ? "-0" : String(n);
}

/**
 * Writes a point in its canonical form, always with its unit. Every finite coordinate reads back to the
 * same number, exponent forms such as `1e+21` included; a non-finite one has no written form.
 */
export function formatPoint(p: Point): string {
  return `${p.unit}:${formatNumber(p.x)},${formatNumber(p.y)}`;
}

/** Splits `name=value` at the first `=`; undefined without one. */
function split(s: string): { name: string; value: string } | undefined {
  const eq = s.indexOf("=");
  return eq < 0 ? undefined : { name: s.slice(0, eq), value: s.slice(eq + 1) };
}

/** Reads a locator in one of LOCATOR_FORMS. */
export function parseLocator(s: string, o?: LocatorOptions): Result<Locator, DriveFailure> {
  if (isUnitPoint(s) || isBarePoint(s)) {
    const p = readPoint(s, o, "locator", LOCATOR_FORMS);
    return p.ok ? ok({ by: "point", at: p.value }) : p;
  }
  const parts = split(s);
  if (parts === undefined) return err(usage("locator", s, "expected NAME=VALUE", LOCATOR_FORMS));
  const { name, value } = parts;
  if (value === "") return err(usage("locator", s, `${name}= needs a value`, LOCATOR_FORMS));
  switch (name) {
    case "css":
      return ok({ by: "css", selector: value });
    case "role": {
      const colon = value.indexOf(":");
      const role = colon < 0 ? value : value.slice(0, colon);
      if (!ROLE.test(role)) {
        return err(usage("locator", s, `"${role}" is not a role name`, LOCATOR_FORMS));
      }
      if (colon < 0) return ok({ by: "role", role });
      const accessible = value.slice(colon + 1);
      if (accessible === "") {
        return err(usage("locator", s, "role=ROLE: needs a name after the colon", LOCATOR_FORMS));
      }
      return ok({ by: "role", role, name: accessible });
    }
    case "text":
      return ok({ by: "text", text: value });
    case "text-is":
      return ok({ by: "text", text: value, exact: true });
    case "label":
      return ok({ by: "label", label: value });
    case "id":
      return ok({ by: "id", id: value });
    default:
      return err(usage("locator", s, `unknown locator "${name}"`, LOCATOR_FORMS));
  }
}

/**
 * Writes a locator in its canonical form. parseLocator reads it back to the same value for every locator the
 * grammar can express: a non-empty value, a role of letters, digits, `_` and `-` starting with a letter, a
 * non-empty name, finite coordinates. The types are wider than that. A locator outside it, such as a role
 * holding a colon or an empty name, has no written form: its text serves messages and does not read back.
 */
export function formatLocator(l: Locator): string {
  switch (l.by) {
    case "css":
      return `css=${l.selector}`;
    case "role":
      return l.name === undefined ? `role=${l.role}` : `role=${l.role}:${l.name}`;
    case "text":
      return l.exact === true ? `text-is=${l.text}` : `text=${l.text}`;
    case "label":
      return `label=${l.label}`;
    case "id":
      return `id=${l.id}`;
    case "point":
      return formatPoint(l.at);
    default:
      return assertNever(l, "Locator");
  }
}

/** Reads a condition in one of CONDITION_FORMS. Locators inside it are read with o. */
export function parseCondition(s: string, o?: LocatorOptions): Result<Condition, DriveFailure> {
  const parts = split(s);
  if (parts === undefined)
    return err(usage("condition", s, "expected NAME=VALUE", CONDITION_FORMS));
  const { name, value } = parts;
  if (value === "") return err(usage("condition", s, `${name}= needs a value`, CONDITION_FORMS));
  switch (name) {
    case "visible":
    case "hidden": {
      const at = parseLocator(value, o);
      if (!at.ok) return at;
      return ok({ kind: name, at: at.value });
    }
    case "text":
      return ok({ kind: "text", text: value });
    case "url":
      return ok({ kind: "url", pattern: value });
    case "js":
      return ok({ kind: "js", expr: value });
    case "frontmost":
      return ok({ kind: "frontmost", app: value });
    case "keyboard":
      if (value === "up" || value === "down") return ok({ kind: "keyboard", up: value === "up" });
      return err(usage("condition", s, "keyboard= takes up or down", CONDITION_FORMS));
    case "quiet": {
      const ms = WHOLE.test(value) ? Number(value) : Number.NaN;
      if (!Number.isSafeInteger(ms) || ms < 1) {
        return err(
          usage("condition", s, "quiet= takes whole milliseconds, at least 1", CONDITION_FORMS),
        );
      }
      return ok({ kind: "quiet", quietMs: ms });
    }
    default:
      return err(usage("condition", s, `unknown condition "${name}"`, CONDITION_FORMS));
  }
}

/**
 * Writes a condition in its canonical form. parseCondition reads it back to the same value for every
 * condition the grammar can express: a non-empty value, a locator formatLocator can write and a `quietMs`
 * that is a whole number of at least 1. A condition outside it has no written form: its text serves
 * messages and does not read back.
 */
export function formatCondition(c: Condition): string {
  switch (c.kind) {
    case "visible":
    case "hidden":
      return `${c.kind}=${formatLocator(c.at)}`;
    case "text":
      return `text=${c.text}`;
    case "url":
      return `url=${c.pattern}`;
    case "js":
      return `js=${c.expr}`;
    case "frontmost":
      return `frontmost=${c.app}`;
    case "keyboard":
      return `keyboard=${c.up ? "up" : "down"}`;
    case "quiet":
      return `quiet=${c.quietMs}`;
    default:
      return assertNever(c, "Condition");
  }
}

/**
 * Whether a URL matches a `url=` pattern: with `*` the pattern is a glob over the whole URL (`*` matches
 * any run of characters); without one it is a substring. Every target matches the same way.
 */
export function urlMatches(url: string, pattern: string): boolean {
  if (!pattern.includes("*")) return url.includes(pattern);
  const parts = pattern.split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${parts.join(".*")}$`, "s").test(url);
}
