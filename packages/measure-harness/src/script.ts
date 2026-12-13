// The harness script language: what the Swift runner (harness/UITests/ScriptTests.swift) executes.
// The runner splits commands on exactly " ; " and words on single spaces, force-unwraps every
// number and reads missing words as a crash, so parseScript rejects anything it would misread
// before the expensive build and run. This is its own small language: bare screen points and a
// `wait` command, not drive's units or verbs.

/** Every op the runner implements, in the order of its switch. */
export const HARNESS_OPS = [
  "app",
  "activate",
  "launch",
  "home",
  "wait",
  "shot",
  "tree",
  "guard",
  "tap",
  "press",
  "drag",
  "path",
  "tapid",
  "taplabel",
  "exists",
  "type",
  "frame",
  "tapcontains",
  "value",
  "pinch",
  "state",
  "clock",
] as const;
export type HarnessOp = (typeof HARNESS_OPS)[number];

/**
 * One validated command. Numbers are numbers; bundle ids, names, ids and the clock action are
 * strings; a text op carries its text as one string; `path` carries its start point and segments
 * as the validated tokens (`"x,y"`, `"m:x,y,s"`, ...).
 */
export interface HarnessCommand {
  readonly op: HarnessOp;
  readonly args: readonly (string | number)[];
}

export interface ParsedScript {
  /** Empty when there is any error. */
  commands: HarnessCommand[];
  /** Soft issues: the script runs, but probably not as meant. */
  warnings: string[];
  /** Hard issues: the runner would misread or crash on the script. */
  errors: string[];
  /** The canonical text to hand to the runner (`formatScript(commands)`); empty on errors. */
  script: string;
}

type Arg = "bundle" | "name" | "id" | "coord" | "seconds" | "velocity" | "distance" | "clock";

interface OpSpec {
  readonly args: readonly Arg[];
  /** The rest of the line is one text argument (at least one word). */
  readonly text?: true;
  /** Lands a touch or keystroke: guarded by the runner. */
  readonly touch?: true;
  /** Brings an app to the foreground: a guard should follow. */
  readonly foreground?: true;
}

const SPECS = {
  app: { args: ["bundle"] },
  activate: { args: ["bundle"], foreground: true },
  launch: { args: ["bundle"], foreground: true },
  home: { args: [] },
  wait: { args: ["seconds"] },
  shot: { args: ["name"] },
  tree: { args: ["name"] },
  guard: { args: ["bundle"] },
  tap: { args: ["coord", "coord"], touch: true },
  press: { args: ["coord", "coord", "seconds"], touch: true },
  drag: {
    args: ["coord", "coord", "coord", "coord", "seconds", "velocity", "seconds"],
    touch: true,
  },
  path: { args: [], touch: true }, // parsed by parsePath
  tapid: { args: ["id"], touch: true },
  taplabel: { args: [], text: true, touch: true },
  exists: { args: [], text: true },
  type: { args: [], text: true, touch: true },
  frame: { args: [], text: true },
  tapcontains: { args: [], text: true, touch: true },
  value: { args: ["id"] },
  pinch: { args: ["coord", "coord", "distance", "distance", "seconds"], touch: true },
  state: { args: [] },
  clock: { args: ["clock"] },
} as const satisfies Record<HarnessOp, OpSpec>;

const ARG_HELP: Record<Arg, string> = {
  bundle: "a bundle id such as com.example.app",
  name: "a name of letters, digits, '.', '_' or '-'",
  id: "an accessibility identifier (one word)",
  coord: "a decimal number of screen points",
  seconds: "a decimal number of seconds, 0 or more",
  velocity: "a decimal number above 0",
  distance: "a decimal number of points, 0 or more",
  clock: "start or stop",
};

type NumberKind = "coord" | "seconds" | "velocity" | "distance";

/**
 * The range of each kind of number. The runner turns durations into sample counts with
 * `Int(seconds * 60)`, which traps on an out-of-range Double, so every number is bounded here.
 * Coordinates are points from the app's origin and may be negative.
 */
const RANGES: Record<
  NumberKind,
  { readonly min: number; readonly max: number; readonly open?: true }
> = {
  coord: { min: -10_000, max: 10_000 },
  distance: { min: 0, max: 10_000 },
  seconds: { min: 0, max: 600 },
  velocity: { min: 0, max: 100_000, open: true },
};
/**
 * At most this many decimal places: with the ranges above a number has at most 12 significant
 * digits, so its text, the double and the runner's Double() all hold the same value.
 */
const MAX_DECIMALS = 6;

const DECIMAL = /^-?\d+(\.\d+)?$/;
const BUNDLE = /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const SEPARATOR = " ; ";
const BOM = "\uFEFF";

function hasControl(s: string): boolean {
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** Longest stretch of a token echoed in a message. */
const QUOTE_MAX = 40;

/**
 * A token as messages show it: quoted, cut to QUOTE_MAX characters, with control and invisible
 * format characters (a byte-order mark, zero-width spaces) written as escapes so they show.
 */
function quote(token: string): string {
  const cut = token.length > QUOTE_MAX ? `${token.slice(0, QUOTE_MAX)}...` : token;
  const shown = cut.replace(
    /[\p{Cc}\p{Cf}]/gu,
    (c) => `\\u{${(c.codePointAt(0) ?? 0).toString(16).toUpperCase()}}`,
  );
  return `"${shown}"${token.length > QUOTE_MAX ? ` (${token.length} characters)` : ""}`;
}

function isOp(word: string): word is HarnessOp {
  return Object.hasOwn(SPECS, word);
}

/**
 * A plain decimal as the runner reads it, or undefined. Range and precision are checked apart:
 * a decimal too long for a double reads as Infinity, which the range check refuses.
 */
function decimal(token: string): number | undefined {
  return DECIMAL.test(token) ? Number(token) : undefined;
}

const UNIT: Record<NumberKind, string> = {
  coord: "screen points",
  distance: "points",
  seconds: "seconds",
  velocity: "points per second",
};

function rangeText(kind: NumberKind): string {
  const r = RANGES[kind];
  return `${UNIT[kind]}, ${r.open === true ? `above ${r.min}, up to ${r.max}` : `${r.min} to ${r.max}`}`;
}

/**
 * Why a token that reads as a decimal is still refused (out of range, too many decimal places),
 * or undefined when it is fine.
 */
function numberProblem(kind: NumberKind, token: string, n: number): string | undefined {
  const r = RANGES[kind];
  if (n < r.min || n > r.max || (r.open === true && n === r.min)) {
    return `${quote(token)} is out of range (${rangeText(kind)})`;
  }
  const dot = token.indexOf(".");
  if (dot >= 0 && token.length - dot - 1 > MAX_DECIMALS) {
    return `${quote(token)} has more than ${MAX_DECIMALS} decimal places`;
  }
  return undefined;
}

type Checked = { readonly value: string | number } | { readonly problem: string };

function checkArg(kind: Arg, token: string): Checked {
  const bad = { problem: `${quote(token)} is not ${ARG_HELP[kind]}` };
  switch (kind) {
    case "bundle":
      return BUNDLE.test(token) ? { value: token } : bad;
    case "name":
      return NAME.test(token) ? { value: token } : bad;
    case "id":
      return token.length > 0 ? { value: token } : bad;
    case "clock":
      return token === "start" || token === "stop" ? { value: token } : bad;
    case "coord":
    case "seconds":
    case "distance":
    case "velocity": {
      const n = decimal(token);
      if (n === undefined) return bad;
      const problem = numberProblem(kind, token, n);
      return problem === undefined ? { value: n } : { problem };
    }
    default:
      return bad;
  }
}

interface PathResult {
  readonly errors: string[];
  readonly warnings: string[];
}

/** Comma-separated decimals as runPath's nums() reads them, or undefined. */
function decimals(s: string): number[] | undefined {
  const nums: number[] = [];
  for (const part of s.split(",")) {
    const n = decimal(part);
    if (n === undefined) return undefined;
    nums.push(n);
  }
  return nums;
}

/** The first range or precision problem among a segment's values, read as the given kinds. */
function valuesProblem(s: string, kinds: readonly NumberKind[]): string | undefined {
  const parts = s.split(",");
  for (const [k, part] of parts.entries()) {
    const kind = kinds[Math.min(k, kinds.length - 1)] ?? "seconds";
    const problem = numberProblem(kind, part, Number(part));
    if (problem !== undefined) return problem;
  }
  return undefined;
}

const MOVE_SEGMENTS = new Set(["m", "e", "M"]);
const HOLD_SEGMENTS = new Set(["h", "H"]);

/** Validates `path x0,y0 seg:v,... [shots:t,...] [trees:t,...]` as runPath reads it. */
function checkPath(tokens: readonly string[], where: string): PathResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const [start, ...segments] = tokens;
  const p0 = start === undefined ? undefined : decimals(start);
  if (p0?.length !== 2) {
    errors.push(`${where}: starts with x0,y0 (two decimal numbers), got ${quote(start ?? "")}`);
  } else {
    const problem = valuesProblem(start ?? "", ["coord"]);
    if (problem !== undefined) errors.push(`${where}: start ${problem}`);
  }
  let duration = 0;
  let moves = 0;
  const marks: { kind: string; at: number[] }[] = [];
  const seen = new Set<string>();
  for (const seg of segments) {
    const colon = seg.indexOf(":");
    const key = colon < 0 ? seg : seg.slice(0, colon);
    const values = colon < 0 ? undefined : decimals(seg.slice(colon + 1));
    if (colon < 0 || values === undefined) {
      errors.push(`${where}: segment ${quote(seg)} is not <kind>:<decimal>[,<decimal>...]`);
      continue;
    }
    if (MOVE_SEGMENTS.has(key)) {
      const [, , d] = values;
      if (values.length !== 3 || d === undefined || d < 0) {
        errors.push(`${where}: segment ${quote(seg)} takes x,y,seconds with seconds 0 or more`);
        continue;
      }
      const problem = valuesProblem(seg.slice(colon + 1), ["coord", "coord", "seconds"]);
      if (problem !== undefined) {
        errors.push(`${where}: segment ${quote(seg)}: ${problem}`);
        continue;
      }
      duration += d;
      moves += 1;
    } else if (HOLD_SEGMENTS.has(key)) {
      const [d] = values;
      if (values.length !== 1 || d === undefined || d < 0) {
        errors.push(`${where}: segment ${quote(seg)} takes one duration in seconds, 0 or more`);
        continue;
      }
      const problem = valuesProblem(seg.slice(colon + 1), ["seconds"]);
      if (problem !== undefined) {
        errors.push(`${where}: segment ${quote(seg)}: ${problem}`);
        continue;
      }
      duration += d;
      moves += 1;
    } else if (key === "shots" || key === "trees") {
      if (seen.has(key)) {
        errors.push(`${where}: "${key}:" given twice; the runner keeps only the last`);
        continue;
      }
      seen.add(key);
      if (values.some((v) => v < 0)) {
        errors.push(`${where}: segment ${quote(seg)} takes times of 0 seconds or more`);
        continue;
      }
      const problem = valuesProblem(seg.slice(colon + 1), ["seconds"]);
      if (problem !== undefined) {
        errors.push(`${where}: segment ${quote(seg)}: ${problem}`);
        continue;
      }
      marks.push({ kind: key, at: values });
    } else {
      errors.push(
        `${where}: unknown segment ${quote(key)} (m, e, M: move to x,y over s; h, H: hold s; shots:, trees:)`,
      );
    }
  }
  if (errors.length === 0 && moves === 0) {
    warnings.push(`${where}: no move or hold segment; the finger lifts at once`);
  }
  const end = duration + 0.06; // the runner starts at 0.05 s and lifts 0.01 s after the last point
  for (const m of marks) {
    const late = m.at.filter((t) => t > end);
    if (late.length > 0) {
      warnings.push(
        `${where}: ${m.kind} at ${late.join(", ")} s fall after the finger lifts (${end.toFixed(2)} s)`,
      );
    }
  }
  return { errors, warnings };
}

/** A number as the plain decimal the runner reads, or undefined when it has no such form. */
function formatNumber(n: number): string | undefined {
  if (!Number.isFinite(n)) return undefined;
  const text = String(Object.is(n, -0) ? 0 : n);
  if (!DECIMAL.test(text)) return undefined; // exponent form: too large or too small to send
  const dot = text.indexOf(".");
  return dot >= 0 && text.length - dot - 1 > MAX_DECIMALS ? undefined : text;
}

function commandText(c: HarnessCommand): string {
  return [
    c.op,
    ...c.args.map((a) => (typeof a === "number" ? (formatNumber(a) ?? String(a)) : a)),
  ].join(" ");
}

function sameCommands(a: readonly HarnessCommand[], b: readonly HarnessCommand[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (c, i) =>
        c.op === b[i]?.op &&
        c.args.length === b[i]?.args.length &&
        c.args.every((x, k) => x === b[i]?.args[k]),
    )
  );
}

const SPRINGBOARD = "com.apple.springboard";
/** Names the runner gives the marks of a path (`path-<command>-<mark>-at<seconds>`). */
const PATH_MARK_PREFIXES = ["path-", "pathtree-"];

/**
 * Validates a harness script before any build or run. Commands are separated by " ; " and
 * words by spaces; extra spaces are tolerated, and `script` is the canonical form to send. The
 * canonical form is parsed again and must give the same commands, so `script` always re-parses.
 */
export function parseScript(script: string): ParsedScript {
  if (typeof script !== "string") {
    const got = script === null ? "null" : Array.isArray(script) ? "an array" : typeof script;
    return {
      commands: [],
      warnings: [],
      errors: [`the script must be a string, got ${got}`],
      script: "",
    };
  }
  const bom = script.startsWith(BOM);
  const r = parse(bom ? script.slice(1) : script);
  if (bom) {
    r.warnings.unshift(
      "the script starts with a byte-order mark (U+FEFF); it is left out of the canonical script",
    );
  }
  if (r.errors.length > 0) return r;
  if (!sameCommands(parse(r.script).commands, r.commands)) {
    return {
      commands: [],
      warnings: r.warnings,
      errors: ["the canonical script does not parse back to the same commands"],
      script: "",
    };
  }
  return r;
}

function parse(script: string): ParsedScript {
  const errors: string[] = [];
  const warnings: string[] = [];
  const commands: HarnessCommand[] = [];

  if (hasControl(script)) {
    errors.push(
      'the script contains a line break, tab or other control character; separate commands with " ; "',
    );
  }
  const pieces = script.split(SEPARATOR);
  if (script.trim() === "") errors.push("the script is empty");

  let guard: string | undefined;
  let pendingForeground: { index: number; bundle: string } | undefined;
  const unguarded: number[] = [];
  // What the runner has frontmost, when the script makes it certain; undefined when unknown.
  let appInUse = SPRINGBOARD; // the runner's starting app
  let front: { bundle: string; since: number } | undefined;
  const names = new Map<string, number>();

  pieces.forEach((piece, i) => {
    const index = i + 1;
    if (piece.includes(";")) {
      errors.push(
        `command ${index}: ";" only separates commands and must be written " ; " (a space each side)`,
      );
      return;
    }
    const words = piece.split(" ").filter((w) => w !== "");
    const [op, ...rest] = words;
    if (op === undefined) {
      if (script.trim() !== "") warnings.push(`command ${index} is empty and is skipped`);
      return;
    }
    if (!isOp(op)) {
      errors.push(`command ${index}: unknown op ${quote(op)}; known: ${HARNESS_OPS.join(", ")}`);
      return;
    }
    const where = `command ${index} (${op})`;
    const spec: OpSpec = SPECS[op];
    let args: (string | number)[];
    if (op === "path") {
      const r = checkPath(rest, where);
      errors.push(...r.errors);
      warnings.push(...r.warnings);
      if (r.errors.length > 0) return;
      args = rest;
    } else if (spec.text === true) {
      if (rest.length === 0) {
        errors.push(`${where}: needs text`);
        return;
      }
      const text = rest.join(" ");
      if (piece.trim().slice(op.length).trim() !== text) {
        warnings.push(`${where}: runs of spaces in the text are read as one space`);
      }
      args = [text];
    } else {
      if (rest.length !== spec.args.length) {
        const want = spec.args.map((a) => `<${a}>`).join(" ");
        errors.push(
          `${where}: takes ${spec.args.length} argument${spec.args.length === 1 ? "" : "s"}${want === "" ? "" : ` (${want})`}, got ${rest.length}`,
        );
        return;
      }
      args = [];
      let bad = false;
      spec.args.forEach((kind, k) => {
        const v = checkArg(kind, rest[k] ?? "");
        if ("problem" in v) {
          errors.push(`${where}: argument ${k + 1} ${v.problem}`);
          bad = true;
        } else {
          args.push(v.value);
        }
      });
      if (bad) return;
    }

    // Hard check: a guard on another app than the one certainly frontmost aborts the run there.
    const input = spec.touch === true;
    if ((op === "guard" || (input && guard !== undefined)) && front !== undefined) {
      const wanted = op === "guard" ? String(args[0]) : (guard ?? "");
      if (wanted !== front.bundle) {
        errors.push(
          `${where}: the guard names ${wanted}, but command ${front.since} left ${front.bundle} frontmost; the runner aborts here`,
        );
      }
    }

    // Soft checks on the command sequence. `clock` returns to the app in use, so it neither
    // satisfies nor breaks a pending guard; it taps the host app's own buttons unguarded.
    if (pendingForeground !== undefined && op !== "clock") {
      const p = pendingForeground;
      pendingForeground = undefined;
      if (op !== "guard") {
        warnings.push(
          `command ${p.index}: no guard right after it; put "guard ${p.bundle}" next so no touch lands in another app`,
        );
      } else if (args[0] !== p.bundle) {
        warnings.push(
          `command ${index}: guards ${String(args[0])} right after bringing ${p.bundle} forward`,
        );
      }
    }
    // A guard already in effect on the same app keeps covering it after it comes forward.
    if (spec.foreground === true && guard !== String(args[0]))
      pendingForeground = { index, bundle: String(args[0]) };
    if (op === "guard") guard = String(args[0]);
    if (input && guard === undefined) unguarded.push(index);

    // Track the frontmost app.
    if (op === "app" || spec.foreground === true) appInUse = String(args[0]);
    if (spec.foreground === true || op === "guard")
      front = { bundle: String(args[0]), since: index };
    else if (op === "home") front = { bundle: SPRINGBOARD, since: index };
    else if (op === "clock") front = { bundle: appInUse, since: index };
    else if (input) front = undefined; // a touch may open another app

    if (op === "shot" || op === "tree") {
      const name = `${op} ${String(args[0])}`;
      const first = names.get(name);
      if (first === undefined) names.set(name, index);
      else
        warnings.push(
          `command ${index}: ${name} repeats command ${first}; one overwrites the other`,
        );
      if (PATH_MARK_PREFIXES.some((p) => String(args[0]).startsWith(p))) {
        warnings.push(
          `command ${index}: ${name} may collide with the name of a path mark (path-<command>-<mark>-at<seconds>); choose another`,
        );
      }
    }
    commands.push({ op, args });
  });

  if (pendingForeground !== undefined) {
    warnings.push(`command ${pendingForeground.index}: no guard after it`);
  }
  if (unguarded.length > 0) {
    warnings.push(
      `command${unguarded.length === 1 ? "" : "s"} ${unguarded.join(", ")} touch with no guard in effect`,
    );
  }
  if (errors.length > 0) return { commands: [], warnings, errors, script: "" };
  return { commands, warnings, errors, script: commands.map(commandText).join(SEPARATOR) };
}

/**
 * The canonical script text for commands built in code. Throws a TypeError when the text would
 * not parse back to the same commands: a bad argument, a number with no plain decimal form of at
 * most six decimal places (round it first), or text the runner cannot carry, such as " ; " or a
 * run of spaces inside a text argument. A TypeError, not keel's invariant error, because the
 * package is a leaf with no keel dependencies.
 */
export function formatScript(commands: readonly HarnessCommand[]): string {
  if (!Array.isArray(commands)) {
    throw new TypeError(`formatScript takes an array of commands, got ${describeValue(commands)}`);
  }
  commands.forEach((c: unknown, i) => {
    const problem = commandProblem(c);
    if (problem !== undefined) throw new TypeError(`command ${i + 1}${problem}`);
  });
  const text = commands.map(commandText).join(SEPARATOR);
  const back = parse(text);
  if (back.errors.length > 0)
    throw new TypeError(`invalid harness commands: ${back.errors.join("; ")}`);
  if (!sameCommands(back.commands, commands)) {
    // The checks above leave no known way here; name the first command that changed.
    const i = commands.findIndex((c, k) => !sameCommands([c], back.commands.slice(k, k + 1)));
    throw new TypeError(
      `command ${i + 1}: the text ${quote(text.split(SEPARATOR)[i] ?? "")} reads back as different commands`,
    );
  }
  return text;
}

function describeValue(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "an array";
  return typeof v === "string" ? `the string ${quote(v)}` : typeof v;
}

/**
 * Why a command built in code cannot be written as script text, as a message tail after
 * "command <n>", or undefined. Names the argument; parse() then checks what is left.
 */
function commandProblem(c: unknown): string | undefined {
  if (typeof c !== "object" || c === null) return ` is ${describeValue(c)}, not { op, args }`;
  const { op, args } = c as { op?: unknown; args?: unknown };
  if (typeof op !== "string" || !isOp(op)) {
    return `: unknown op ${typeof op === "string" ? quote(op) : describeValue(op)}; known: ${HARNESS_OPS.join(", ")}`;
  }
  const where = ` (${op})`;
  if (!Array.isArray(args)) return `${where}: args must be an array, got ${describeValue(args)}`;
  const spec: OpSpec = SPECS[op];
  if (spec.text === true && args.length !== 1) {
    return `${where}: takes its text as one string argument, got ${args.length} arguments`;
  }
  for (const [k, a] of args.entries()) {
    const arg = `${where}: argument ${k + 1}`;
    const kind: Arg | "text" | "path" =
      op === "path" ? "path" : spec.text === true ? "text" : (spec.args[k] ?? "id");
    const numeric =
      kind === "coord" || kind === "seconds" || kind === "distance" || kind === "velocity";
    if (typeof a === "number") {
      if (!numeric) return `${arg} is the number ${String(a)}; pass it as a string`;
      if (formatNumber(a) === undefined) {
        return `${arg} ${String(a)} has no plain decimal form with at most ${MAX_DECIMALS} decimal places; round it`;
      }
      continue;
    }
    if (typeof a !== "string") return `${arg} is ${describeValue(a)}; pass a string or a number`;
    if (numeric) return `${arg} is the string ${quote(a)}; pass the number`;
    if (hasControl(a))
      return `${arg} ${quote(a)} contains a line break, tab or other control character`;
    if (a.includes(";")) {
      return `${arg} ${quote(a)} contains ";", which the runner reads as the command separator`;
    }
    if (kind !== "text" && a.includes(" ")) {
      return `${arg} ${quote(a)} contains a space; the runner splits words on spaces`;
    }
    if (a !== a.trim() || a.includes("  ")) {
      return `${arg} ${quote(a)} has a leading or trailing space or a run of spaces; the runner reads them as one space`;
    }
  }
  return undefined;
}
