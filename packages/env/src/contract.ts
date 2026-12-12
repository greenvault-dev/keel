// defineEnv: an app's environment contract. One declaration loads the environment (every problem at once),
// writes .env.example and lists the secrets as a SecretManifest.

import { err, ok, type Result } from "@keel-kit/result";
import { InvariantError } from "@keel-kit/result/invariant";
import type { z } from "zod";
import {
  type EnvFailure,
  EnvFailures,
  type EnvProblem,
  EnvProblems,
  type ReadFailure,
} from "./failures.ts";
import type { SecretManifest } from "./manifest.ts";
import { problemsHeading } from "./problems.ts";
import { RUNTIME_MODES, type RuntimeMode, Secret } from "./secret.ts";
import {
  type EnvEntry,
  type EnvShape,
  type InferEnv,
  type OneOf,
  schemaCoversUnset,
  type VarGroup,
  type VarSpec,
} from "./spec.ts";

/** Where a load reads from: the variables, and the secret files they name. */
export interface EnvSource {
  env: Readonly<Record<string, string | undefined>>;
  /** The whole file as text, unchanged. Never throws: a failure is a ReadFailure. */
  readFile(path: string): Result<string, ReadFailure>;
}

export interface Loaded<S extends EnvShape> {
  values: InferEnv<S>;
  mode: RuntimeMode;
  /** Every secret as it was read (and as parsed, when that is a different string): the exact-value list for a Redactor. */
  secretValues(): readonly string[];
}

export const VAR_ROLES = ["value", "switch", "mode"] as const;
export type VarRole = (typeof VAR_ROLES)[number];

/** One environment variable a contract reads, as example(), manifest() and the conformance kit see it. */
export interface EnvVarInfo {
  /** The full variable name. */
  readonly name: string;
  /** A declared value, the on/off switch of a group, or the mode variable. */
  readonly role: VarRole;
  readonly description: string;
  readonly secret: boolean;
  /** For a secret: the variable that may name a file holding it instead. */
  readonly fileVar?: string;
  /** The modes in which it must be set; for a group member, while its group is on. */
  readonly requiredIn: readonly RuntimeMode[];
  /** The label of the group it belongs to or switches. */
  readonly group?: string;
  /** The name of the envOneOf its group belongs to. */
  readonly oneOf?: string;
  /** Set with `oneOf`: whether that envOneOf is required, so that no group on is `none_of_required`. */
  readonly oneOfRequired?: boolean;
}

export interface EnvContract<S extends EnvShape> {
  readonly prefix: string;
  /**
   * Reads every variable and secret file; fails with every problem found, never just the first. A schema that
   * throws makes its variable `invalid`; the thrown error is dropped, so its message cannot leak the value.
   */
  load(source: EnvSource): Result<Loaded<S>, EnvFailure>;
  /** .env.example text, never a real-looking secret. */
  example(): string;
  manifest(): SecretManifest;
  /** One contract over both declarations; each keeps its own prefix. A key or name declared twice is a bug. */
  merge<T extends EnvShape>(other: EnvContract<T>): EnvContract<S & T>;
  /** Every variable the contract reads, in declaration order, the mode variable first. */
  vars(): readonly EnvVarInfo[];
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PREFIX = /^[A-Za-z0-9_]*$/;
const FILE_SUFFIX = "_FILE";
const SWITCH_ON: ReadonlySet<string> = new Set(["on", "true", "1"]);
const SWITCH_OFF: ReadonlySet<string> = new Set(["off", "false", "0"]);

interface Part {
  readonly prefix: string;
  readonly shape: EnvShape;
}

/**
 * Declares an app's environment. Each variable's env name is `prefix` plus its key; `modeVar` is a full
 * variable name (for example the platform's usual one) whose value picks the RuntimeMode, production when
 * unset. Without `modeVar` the mode is production.
 */
export function defineEnv<const S extends EnvShape>(o: {
  prefix: string;
  vars: S;
  modeVar?: string;
}): EnvContract<S> {
  return new DefinedEnv<S>(o.prefix, [{ prefix: o.prefix, shape: o.vars }], o.modeVar);
}

class DefinedEnv<S extends EnvShape> implements EnvContract<S> {
  readonly prefix: string;
  readonly #parts: readonly Part[];
  readonly #modeVar: string | undefined;
  readonly #vars: readonly EnvVarInfo[];

  constructor(prefix: string, parts: readonly Part[], modeVar: string | undefined) {
    this.prefix = prefix;
    this.#parts = parts;
    this.#modeVar = modeVar;
    this.#vars = describe(parts, modeVar);
  }

  load(source: EnvSource): Result<Loaded<S>, EnvFailure> {
    const problems: EnvProblem[] = [];
    const ctx: Ctx = {
      env: source.env,
      source,
      mode: readMode(source.env, this.#modeVar, problems),
      problems,
      secrets: new Set(),
    };
    const values: Record<string, unknown> = {};
    for (const part of this.#parts)
      for (const [key, entry] of Object.entries(part.shape))
        values[key] = readEntry(ctx, part.prefix, key, entry);
    checkUnknown(ctx, this.#parts, this.#vars);
    if (problems.length > 0)
      return err(EnvFailures.make("env_invalid", problemsHeading(problems), { problems }));
    return ok(loaded<S>(Object.freeze(values), ctx.mode, [...ctx.secrets]));
  }

  example(): string {
    return exampleText(this.#parts, this.#modeVar);
  }

  manifest(): SecretManifest {
    return {
      version: 1,
      entries: this.#vars
        .filter((v) => v.role === "value" && v.secret)
        .map((v) => ({
          name: v.name,
          fileVar: v.fileVar ?? `${v.name}${FILE_SUFFIX}`,
          description: v.description,
          // A group member is needed only while its group is on, so no mode requires it outright.
          requiredIn: v.group === undefined ? [...v.requiredIn] : [],
        })),
    };
  }

  merge<T extends EnvShape>(other: EnvContract<T>): EnvContract<S & T> {
    if (!(#parts in other))
      throw new InvariantError(
        "merge takes a contract made by defineEnv from this copy of the package",
      );
    const otherMode = other.#modeVar;
    if (this.#modeVar !== undefined && otherMode !== undefined && this.#modeVar !== otherMode)
      throw new InvariantError(`merge: two mode variables, ${this.#modeVar} and ${otherMode}`);
    return new DefinedEnv<S & T>(
      this.prefix,
      [...this.#parts, ...other.#parts],
      this.#modeVar ?? otherMode,
    );
  }

  vars(): readonly EnvVarInfo[] {
    return this.#vars;
  }
}

/**
 * The one unchecked step: the walk over the shape builds exactly the object InferEnv<S> describes, which
 * TypeScript cannot follow through a run-time walk. The overload states that type.
 */
function loaded<S extends EnvShape>(
  values: Readonly<Record<string, unknown>>,
  mode: RuntimeMode,
  secrets: readonly string[],
): Loaded<S>;
function loaded(
  values: Readonly<Record<string, unknown>>,
  mode: RuntimeMode,
  secrets: readonly string[],
): {
  values: Readonly<Record<string, unknown>>;
  mode: RuntimeMode;
  secretValues(): readonly string[];
} {
  const frozen = Object.freeze(secrets);
  return Object.freeze({ values, mode, secretValues: () => frozen });
}

// ---- Describing the declaration ----

function describe(parts: readonly Part[], modeVar: string | undefined): readonly EnvVarInfo[] {
  const out: EnvVarInfo[] = [];
  if (modeVar !== undefined)
    out.push({
      name: modeVar,
      role: "mode",
      description: `The runtime mode: ${RUNTIME_MODES.join(", ")}. Unset means production.`,
      secret: false,
      requiredIn: [],
    });
  const keys = new Set<string>();
  const labels = new Set<string>();
  for (const { prefix, shape } of parts) {
    if (!PREFIX.test(prefix))
      throw new InvariantError(
        `defineEnv: the prefix ${prefix} may hold only letters, digits and _`,
      );
    for (const [key, entry] of Object.entries(shape)) {
      unique(keys, key, "the key");
      if (entry.kind === "var") out.push(varInfo(prefix + key, entry, {}));
      else if (entry.kind === "group") {
        unique(labels, entry.group, "the group");
        out.push(...groupInfo(prefix, entry, {}));
      } else {
        unique(labels, entry.name, "the envOneOf");
        for (const g of Object.values(entry.groups)) {
          unique(labels, g.group, "the group");
          out.push(...groupInfo(prefix, g, { oneOf: entry.name, oneOfRequired: entry.required }));
        }
      }
    }
  }
  const names = new Set<string>();
  for (const v of out) {
    for (const name of v.fileVar === undefined ? [v.name] : [v.name, v.fileVar]) {
      if (!ENV_NAME.test(name))
        throw new InvariantError(`defineEnv: ${name} is not a valid variable name`);
      unique(names, name, "the variable");
    }
  }
  return Object.freeze(out.map((v) => Object.freeze(v)));
}

function unique(set: Set<string>, value: string, what: string): void {
  if (set.has(value)) throw new InvariantError(`defineEnv: ${what} ${value} is declared twice`);
  set.add(value);
}

function varInfo(
  name: string,
  spec: VarSpec,
  at: Pick<EnvVarInfo, "group" | "oneOf" | "oneOfRequired">,
): EnvVarInfo {
  return {
    name,
    role: "value",
    description: spec.meta.description,
    secret: spec.secret,
    ...(spec.secret ? { fileVar: `${name}${FILE_SUFFIX}` } : {}),
    requiredIn: spec.requiredIn,
    ...at,
  };
}

function groupInfo(
  prefix: string,
  g: VarGroup,
  at: Pick<EnvVarInfo, "oneOf" | "oneOfRequired">,
): EnvVarInfo[] {
  const out: EnvVarInfo[] = [];
  if (g.switch !== undefined)
    out.push({
      name: prefix + g.switch,
      role: "switch",
      description: `Turns ${g.group} on or off.`,
      secret: false,
      requiredIn: [],
      group: g.group,
      ...at,
    });
  for (const [key, spec] of Object.entries(g.vars))
    out.push(varInfo(prefix + key, spec, { group: g.group, ...at }));
  return out;
}

// ---- Loading ----

interface Ctx {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly source: EnvSource;
  readonly mode: RuntimeMode;
  readonly problems: EnvProblem[];
  readonly secrets: Set<string>;
}

type Read = { readonly ok: true; readonly value: unknown } | { readonly ok: false };
const FAILED: Read = { ok: false };
const value = (v: unknown): Read => ({ ok: true, value: v });

type Raw =
  | { readonly state: "unset" }
  | { readonly state: "set"; readonly text: string }
  | { readonly state: "broken" };
const UNSET: Raw = { state: "unset" };
const BROKEN: Raw = { state: "broken" };

/** An empty variable counts as unset, as most env loaders write an unset one. */
const present = (v: string | undefined): string | undefined => (v === "" ? undefined : v);

function problem(
  ctx: Ctx,
  kind: EnvProblem["kind"],
  name: string,
  message: string,
  cause?: unknown,
): void {
  ctx.problems.push(EnvProblems.make(kind, message, { name }, cause));
}

function readMode(
  env: Readonly<Record<string, string | undefined>>,
  modeVar: string | undefined,
  problems: EnvProblem[],
): RuntimeMode {
  if (modeVar === undefined) return "production";
  const text = present(env[modeVar]);
  if (text === undefined) return "production";
  const mode = RUNTIME_MODES.find((m) => m === text);
  if (mode !== undefined) return mode;
  problems.push(
    EnvProblems.make("invalid", `${modeVar} must be one of ${RUNTIME_MODES.join(", ")}`, {
      name: modeVar,
    }),
  );
  return "production";
}

function readEntry(ctx: Ctx, prefix: string, key: string, entry: EnvEntry): unknown {
  if (entry.kind === "group") return readGroup(ctx, prefix, entry).value;
  if (entry.kind === "oneOf") return readOneOf(ctx, prefix, entry);
  const name = prefix + key;
  const read = readVar(ctx, name, entry, () => {
    const file = entry.secret ? ` (or ${name}${FILE_SUFFIX})` : "";
    problem(ctx, "missing", name, `${name}${file} is required${requiredText(entry, ctx.mode)}`);
  });
  return read.ok ? read.value : undefined;
}

/** The names set for a variable: itself and, for a secret, its file variable. */
function setNames(ctx: Ctx, name: string, secret: boolean): string[] {
  const names = secret ? [name, `${name}${FILE_SUFFIX}`] : [name];
  return names.filter((n) => present(ctx.env[n]) !== undefined);
}

function readRaw(ctx: Ctx, name: string, secret: boolean): Raw {
  const text = present(ctx.env[name]);
  if (!secret) return text === undefined ? UNSET : { state: "set", text };
  const fileVar = `${name}${FILE_SUFFIX}`;
  const path = present(ctx.env[fileVar]);
  if (path === undefined) return text === undefined ? UNSET : { state: "set", text };
  if (text !== undefined) {
    problem(ctx, "value_and_file", name, `${name} and ${fileVar} are both set; keep one`);
    return BROKEN;
  }
  const read = ctx.source.readFile(path);
  if (!read.ok) {
    const why = read.error.kind.replaceAll("_", " ");
    problem(
      ctx,
      "file_unreadable",
      fileVar,
      `${fileVar} names a file that cannot be read (${why}): ${path}`,
      read.error,
    );
    return BROKEN;
  }
  // A file written by an editor or echo ends in a line break that is not part of the secret.
  const content = read.value.replace(/(?:\r?\n)+$/, "");
  if (content.trim() === "") {
    problem(ctx, "file_empty", fileVar, `${fileVar} names an empty file: ${path}`);
    return BROKEN;
  }
  return { state: "set", text: content };
}

const THREW = Symbol("threw");

/**
 * zod's safeParse, which still lets a transform, refinement or preprocess throw. A throw is caught here and
 * dropped whole: its message may quote the value (JSON.parse does), so neither it nor the error reaches a
 * problem.
 */
function tryParse(schema: z.ZodType, input: unknown): z.ZodSafeParseResult<unknown> | typeof THREW {
  try {
    return schema.safeParse(input);
  } catch {
    return THREW;
  }
}

function threw(ctx: Ctx, name: string): Read {
  problem(
    ctx,
    "invalid",
    name,
    `${name} is invalid: its schema threw instead of returning an issue (report a bad value with ctx.addIssue; schemas must be synchronous)`,
  );
  return FAILED;
}

function parse(ctx: Ctx, name: string, spec: VarSpec, text: string): Read {
  const parsed = tryParse(spec.schema, text);
  if (parsed === THREW) return threw(ctx, name);
  if (!parsed.success) {
    // A secret's message keeps to the issue codes, so nothing about the value reaches a log.
    const detail = spec.secret
      ? [...new Set(parsed.error.issues.map((i) => i.code))].join(", ")
      : parsed.error.issues.map((i) => i.message).join("; ");
    problem(ctx, "invalid", name, `${name} is invalid: ${detail}`);
    return FAILED;
  }
  if (!spec.secret) return value(parsed.data);
  ctx.secrets.add(text);
  if (typeof parsed.data === "string" && parsed.data !== "") ctx.secrets.add(parsed.data);
  // A Secret always holds a value: an optional secret's schema that parses to undefined leaves it unset.
  return value(parsed.data === undefined ? undefined : new Secret(parsed.data));
}

/**
 * An unset variable: a problem where it is required, else its default, else what a schema that declares the
 * unset case makes of undefined (always undefined for a secret, as envVar refuses a schema default), else
 * undefined. A schema that only coerces undefined is never asked, so it cannot invent a value.
 */
function absent(ctx: Ctx, name: string, spec: VarSpec, report: () => void): Read {
  if (spec.requiredIn.includes(ctx.mode)) {
    report();
    return FAILED;
  }
  if (spec.meta.default !== undefined) return value(spec.meta.default);
  if (schemaCoversUnset(spec.schema)) {
    const parsed = tryParse(spec.schema, undefined);
    if (parsed === THREW) return threw(ctx, name);
    if (parsed.success) return value(parsed.data);
  }
  return value(undefined);
}

function readVar(ctx: Ctx, name: string, spec: VarSpec, report: () => void): Read {
  const raw = readRaw(ctx, name, spec.secret);
  if (raw.state === "broken") return FAILED;
  if (raw.state === "set") return parse(ctx, name, spec, raw.text);
  return absent(ctx, name, spec, report);
}

function requiredText(spec: VarSpec, mode: RuntimeMode): string {
  return spec.requiredIn.length === RUNTIME_MODES.length ? "" : ` in ${mode}`;
}

interface GroupRead {
  readonly active: boolean;
  readonly value: Readonly<Record<string, unknown>> | undefined;
  /** The variables of the group that are set, the switch included. */
  readonly set: readonly string[];
}

function readGroup(ctx: Ctx, prefix: string, g: VarGroup): GroupRead {
  const members = Object.entries(g.vars).map(([key, spec]) => ({ key, name: prefix + key, spec }));
  const memberSet = members.flatMap((m) => setNames(ctx, m.name, m.spec.secret));
  const off: GroupRead = { active: false, value: undefined, set: memberSet };
  let sw: string | undefined;
  if (g.switch !== undefined) {
    sw = prefix + g.switch;
    const text = present(ctx.env[sw]);
    const on = text === undefined ? false : switchValue(text);
    if (on === undefined) {
      problem(ctx, "invalid", sw, `${sw} must be on or off`);
      return { ...off, set: [sw, ...memberSet] };
    }
    if (!on) {
      for (const name of memberSet)
        problem(
          ctx,
          "stray_while_off",
          name,
          `${name} is set while ${g.group} is off; set ${sw}=on or remove it`,
        );
      return off;
    }
  } else if (memberSet.length === 0) return off;

  const values: Record<string, unknown> = {};
  let complete = true;
  for (const m of members) {
    const read = readVar(ctx, m.name, m.spec, () => {
      const why =
        sw === undefined
          ? `${g.group} is incomplete: ${m.name} is unset while ${memberSet.join(", ")} ${memberSet.length === 1 ? "is" : "are"} set`
          : `${m.name} is required${requiredText(m.spec, ctx.mode)} while ${sw} is on`;
      problem(ctx, "partial_group", m.name, why);
    });
    if (read.ok) values[m.key] = read.value;
    else complete = false;
  }
  return {
    active: true,
    value: complete ? Object.freeze(values) : undefined,
    set: sw === undefined ? memberSet : [sw, ...memberSet],
  };
}

function switchValue(text: string): boolean | undefined {
  const t = text.toLowerCase();
  if (SWITCH_ON.has(t)) return true;
  if (SWITCH_OFF.has(t)) return false;
  return undefined;
}

function readOneOf(ctx: Ctx, prefix: string, o: OneOf): unknown {
  const reads = Object.entries(o.groups).map(([which, g]) => ({
    which,
    g,
    read: readGroup(ctx, prefix, g),
  }));
  const active = reads.filter((r) => r.read.active);
  const choices = reads.map((r) => r.which).join(", ");
  if (active.length > 1) {
    const set = active.map((r) => `${r.which} (${r.read.set.join(", ")})`).join(" and ");
    problem(
      ctx,
      "conflicting_groups",
      o.name,
      `${o.name}: set only one of ${choices}; set now: ${set}`,
    );
    return undefined;
  }
  const [chosen] = active;
  if (chosen === undefined) {
    if (o.required) {
      const options = reads
        .map((r) => `${r.which} (${groupNames(prefix, r.g).join(", ")})`)
        .join(" or ");
      problem(ctx, "none_of_required", o.name, `${o.name}: set one of ${options}`);
    }
    return undefined;
  }
  return chosen.read.value === undefined
    ? undefined
    : Object.freeze({ which: chosen.which, values: chosen.read.value });
}

/** The variables an operator sets to turn a group on: the switch, then the members. */
function groupNames(prefix: string, g: VarGroup): string[] {
  const members = Object.keys(g.vars).map((key) => prefix + key);
  return g.switch === undefined ? members : [prefix + g.switch, ...members];
}

function checkUnknown(ctx: Ctx, parts: readonly Part[], vars: readonly EnvVarInfo[]): void {
  const prefixes = parts.map((p) => p.prefix).filter((p) => p !== "");
  if (prefixes.length === 0) return;
  const known = new Set(
    vars.flatMap((v) => (v.fileVar === undefined ? [v.name] : [v.name, v.fileVar])),
  );
  // A _FILE twin of a declared variable that is not a secret: say why it is refused.
  const plain = new Set(vars.filter((v) => !v.secret).map((v) => v.name));
  for (const name of Object.keys(ctx.env).toSorted()) {
    if (present(ctx.env[name]) === undefined || known.has(name)) continue;
    const prefix = prefixes.find((p) => name.startsWith(p));
    if (prefix === undefined) continue;
    const base = name.endsWith(FILE_SUFFIX) ? name.slice(0, -FILE_SUFFIX.length) : undefined;
    const hint =
      base !== undefined && plain.has(base)
        ? `; ${base} is not a secret, and only secrets accept ${FILE_SUFFIX}`
        : "";
    problem(
      ctx,
      "unknown_prefixed",
      name,
      `${name} starts with ${prefix} but is not declared${hint}`,
    );
  }
}

// ---- .env.example ----

const HEADER =
  "# Generated from the environment contract. Change the contract, then regenerate this file.";

function exampleText(parts: readonly Part[], modeVar: string | undefined): string {
  const blocks: string[] = [HEADER];
  if (modeVar !== undefined)
    blocks.push(
      `# The runtime mode: ${RUNTIME_MODES.join(", ")}. Unset means production.\n${modeVar}=`,
    );
  for (const { prefix, shape } of parts)
    for (const [key, entry] of Object.entries(shape)) {
      if (entry.kind === "var") blocks.push(varBlock(prefix + key, entry, false));
      else if (entry.kind === "group") blocks.push(groupBlock(prefix, entry));
      else {
        const keys = Object.keys(entry.groups).join(", ");
        blocks.push(`# ${entry.name}: ${entry.required ? "exactly" : "at most"} one of ${keys}.`);
        for (const g of Object.values(entry.groups)) blocks.push(groupBlock(prefix, g));
      }
    }
  return `${blocks.join("\n\n")}\n`;
}

function groupBlock(prefix: string, g: VarGroup): string {
  const sw = g.switch === undefined ? undefined : prefix + g.switch;
  const head =
    sw === undefined
      ? `# ${g.group}: set all of these or none.`
      : `# ${g.group}: off unless ${sw}=on; then set all of these.\n# ${sw}=on`;
  const members = Object.entries(g.vars).map(([key, spec]) => varBlock(prefix + key, spec, true));
  return [head, ...members].join("\n\n");
}

function varBlock(name: string, spec: VarSpec, commented: boolean): string {
  const lines = spec.meta.description.split("\n").map((l) => `# ${l}`.trimEnd());
  const facts: string[] = [];
  if (spec.secret)
    facts.push(`secret; or put it in a file and set ${name}${FILE_SUFFIX} to its path`);
  const modes = spec.requiredIn;
  const fallback =
    spec.secret || spec.meta.default === undefined ? undefined : asText(spec.meta.default);
  if (modes.length === RUNTIME_MODES.length) facts.push("required");
  else if (modes.length > 0) facts.push(`required in ${modes.join(", ")}`);
  else if (fallback === undefined) facts.push("optional");
  if (fallback !== undefined) facts.push(`default ${fallback}`);
  lines.push(`# ${facts.join("; ")}`);
  // A secret never shows a value, not even the example its declaration gives.
  const shown = spec.secret ? "" : (spec.meta.example ?? fallback ?? "");
  lines.push(`${commented ? "# " : ""}${name}=${quote(shown)}`);
  return lines.join("\n");
}

function asText(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") return String(v);
  return JSON.stringify(v) ?? "";
}

function quote(v: string): string {
  return /^[A-Za-z0-9_./:@,+-]*$/.test(v) ? v : JSON.stringify(v);
}
