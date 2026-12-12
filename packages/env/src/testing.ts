// The contracts of env. envContractContract runs against any app's EnvContract; envSourceContract against
// every EnvSource, the process one and the fake in ./testing/env-source alike.

import {
  type CaseContext,
  type Contract,
  defineContract,
  type RunOptions,
  runContract,
  type TestApi,
} from "@keel-kit/contract-kit";
import type { EnvContract, EnvSource, EnvVarInfo } from "./contract.ts";
import { type EnvProblem, ReadFailures } from "./failures.ts";
import { secretManifestSchema } from "./manifest.ts";
import { asyncMessage } from "./parse.ts";
import { SECRET_TEXT, Secret } from "./secret.ts";
import type { EnvShape } from "./spec.ts";
import { fakeEnvSource } from "./testing/env-source.ts";

type Make<S> = () => S | Promise<S>;
type AnyEnvContract = EnvContract<EnvShape>;

// ---- envContractContract ----

/** What envContractContract runs against: an app's contract, and an environment it loads from. */
export interface EnvContractSubject {
  readonly contract: AnyEnvContract;
  /**
   * A valid value for every non-secret variable the contract reads, group members and the members of every
   * envOneOf group included. The kit turns every switch on, picks each group of an envOneOf in turn, and
   * sets every secret itself, to a value of its own unless this gives one (for a secret whose schema rejects
   * the kit's value; give it a value found nowhere else). Without it, a contract that needs any non-secret
   * value fails the case that loads it.
   */
  readonly validEnv?: Readonly<Record<string, string>>;
}

export interface EnvContractConformanceOptions extends RunOptions {
  /** See EnvContractSubject.validEnv. */
  readonly validEnv?: Readonly<Record<string, string>>;
}

const MISSING_FILE = "/keel-env-contract/missing-file";
const loadedPath = (i: number): string => `/keel-env-contract/loaded-${i}`;
const EMPTY_FILE = "/keel-env-contract/empty-file";

/** A long, distinct value per secret, which no message or serialised value may ever contain. */
const canary = (i: number): string => `keel-env-canary-${i}-Zq8vR2mX5tLw9pK3`;

const secretVars = (c: AnyEnvContract): EnvVarInfo[] =>
  c.vars().filter((v) => v.role === "value" && v.secret);

const fileVarOf = (v: EnvVarInfo): string => v.fileVar ?? `${v.name}_FILE`;

/** The names a variable may be set under: itself and, for a secret, its file variable. */
const namesOf = (v: EnvVarInfo): string[] =>
  v.fileVar === undefined ? [v.name] : [v.name, v.fileVar];

/** Every group switch set to on, so the secrets of switched groups are read rather than stray. */
const switchesOn = (c: AnyEnvContract): Record<string, string> =>
  Object.fromEntries(
    c
      .vars()
      .filter((v) => v.role === "switch")
      .map((v) => [v.name, "on"]),
  );

/** The problems of a load; an empty list when it loaded. */
function problemsOf(c: AnyEnvContract, source: EnvSource): readonly EnvProblem[] {
  const r = c.load(source);
  return r.ok ? [] : r.error.problems;
}

const has = (problems: readonly EnvProblem[], kind: EnvProblem["kind"], name: string): boolean =>
  problems.some((p) => p.kind === kind && p.name === name);

interface OneOfInfo {
  readonly required: boolean;
  /** Group label to the variables of that group, its switch included. */
  readonly groups: Map<string, EnvVarInfo[]>;
}

/** The envOneOfs of a contract by name. */
function oneOfs(c: AnyEnvContract): Map<string, OneOfInfo> {
  const out = new Map<string, OneOfInfo>();
  for (const v of c.vars()) {
    if (v.oneOf === undefined || v.group === undefined) continue;
    const o = out.get(v.oneOf) ?? { required: v.oneOfRequired === true, groups: new Map() };
    o.groups.set(v.group, [...(o.groups.get(v.group) ?? []), v]);
    out.set(v.oneOf, o);
  }
  return out;
}

/** Every Secret in loaded values, inside groups and envOneOf values too. */
function secretsIn(v: unknown): Secret<unknown>[] {
  if (v instanceof Secret) return [v];
  if (typeof v !== "object" || v === null) return [];
  return Object.values(v).flatMap(secretsIn);
}

const lineFor = (name: string): RegExp => new RegExp(`^(?:# )?${name}=(.*)$`, "m");

function noCanary(ctx: CaseContext, text: string, count: number, label: string): void {
  const leaked = Array.from({ length: count }, (_, i) => canary(i)).filter((c) => text.includes(c));
  ctx.equal(leaked, [], label);
}

/** One environment that should load: validEnv narrowed to one group of each envOneOf, with its secrets. */
interface LoadRun {
  readonly label: string;
  readonly env: Readonly<Record<string, string>>;
  readonly secrets: readonly {
    readonly name: string;
    readonly fileVar: string;
    readonly value: string;
  }[];
}

/**
 * Run k turns on group k (wrapping round) of every envOneOf and leaves its other groups unset; everything
 * outside an envOneOf is on in every run. Together the runs set every secret at least once.
 */
function loadRuns(s: EnvContractSubject): LoadRun[] {
  const vars = s.contract.vars();
  const valid = s.validEnv ?? {};
  const choices = [...oneOfs(s.contract).values()].map((o) => [...o.groups.entries()]);
  const count = Math.max(1, ...choices.map((groups) => groups.length));
  const secretIndex = new Map(secretVars(s.contract).map((v, i) => [v.name, i]));
  return Array.from({ length: count }, (_run, k) => {
    const chosen = choices
      .map((groups) => groups[k % groups.length]?.[0])
      .filter((g) => g !== undefined);
    const left = new Set(
      choices.flatMap((groups) =>
        groups
          .filter((_group, j) => j !== k % groups.length)
          .flatMap(([, members]) => members.flatMap(namesOf)),
      ),
    );
    const live = vars.filter((v) => !left.has(v.name));
    const secrets = live
      .filter((v) => v.role === "value" && v.secret)
      .map((v) => ({
        name: v.name,
        fileVar: fileVarOf(v),
        value: valid[v.name] ?? canary(secretIndex.get(v.name) ?? 0),
      }));
    const setBySecrets = new Set(secrets.flatMap((x) => [x.name, x.fileVar]));
    const env = Object.fromEntries([
      ...Object.entries(valid).filter(([n]) => !left.has(n) && !setBySecrets.has(n)),
      ...live.filter((v) => v.role === "switch").map((v) => [v.name, "on"] as const),
    ]);
    return { label: chosen.length === 0 ? "" : ` (${chosen.join(", ")})`, env, secrets };
  });
}

/** A problem of a schema that returned a promise: no value makes it load, so it gets a hint of its own. */
const isAsync = (p: EnvProblem): boolean =>
  p.kind === "invalid" && p.message === asyncMessage(p.name);

/**
 * What to pass so a load succeeds: values for the non-secret variables, and for a secret whose schema
 * rejected its value, a value that schema accepts. The hint says whose value was rejected: the kit's own, or
 * the one validEnv gave. A schema that returned a promise is named as the cause instead, as no value makes it
 * load.
 */
function loadHint(
  c: AnyEnvContract,
  problems: readonly EnvProblem[],
  given: Readonly<Record<string, string>>,
): string {
  const secrets = new Set(secretVars(c).map((v) => v.name));
  const rejects = (p: EnvProblem): boolean =>
    p.kind === "invalid" && secrets.has(p.name) && !isAsync(p);
  const hints: string[] = [];
  const async = problems.filter(isAsync).map((p) => p.name);
  if (async.length > 0)
    hints.push(
      `the schema of ${async.join(", ")} returned a promise; env schemas must be synchronous`,
    );
  if (problems.some((p) => !rejects(p) && !isAsync(p)))
    hints.push("pass validEnv with a value for every non-secret variable");
  const rejected = problems.filter(rejects).map((p) => p.name);
  const kits = rejected.filter((n) => !Object.hasOwn(given, n));
  const givens = rejected.filter((n) => Object.hasOwn(given, n));
  if (kits.length > 0)
    hints.push(
      `the schema of secret ${kits.join(", ")} rejects the kit's own value; give validEnv a value it accepts, found nowhere else`,
    );
  if (givens.length > 0)
    hints.push(
      `the schema of secret ${givens.join(", ")} rejects the value validEnv gives; give one it accepts, found nowhere else`,
    );
  return hints.join("; ");
}

export const envContractContract: Contract<EnvContractSubject> = defineContract<EnvContractSubject>(
  "env-contract",
  [
    {
      name: "every secret var is in the manifest with its file var, and nothing else is",
      run({ contract: c }, ctx) {
        const manifest = c.manifest();
        ctx.equal(secretManifestSchema.safeParse(manifest).success, true, "the manifest parses");
        ctx.equal(
          manifest.entries.map((e) => [e.name, e.fileVar]),
          secretVars(c).map((v) => [v.name, fileVarOf(v)]),
          "manifest entries",
        );
      },
    },
    {
      name: "example() names every variable and never gives a secret a value",
      run({ contract: c }, ctx) {
        const example = c.example();
        for (const v of c.vars()) {
          const line = lineFor(v.name).exec(example);
          ctx.equal(line !== null, true, `${v.name} in example()`);
          if (v.secret) ctx.equal(line?.[1], "", `${v.name} has no value in example()`);
        }
      },
    },
    {
      name: "a secret set both directly and as a file is value_and_file",
      run({ contract: c }, ctx) {
        const secrets = secretVars(c);
        const env = {
          ...switchesOn(c),
          ...Object.fromEntries(
            secrets.flatMap((v, i) => [
              [v.name, canary(i)],
              [fileVarOf(v), `/keel-env-contract/${i}`],
            ]),
          ),
        };
        const files = Object.fromEntries(
          secrets.map((_, i) => [`/keel-env-contract/${i}`, canary(i)]),
        );
        const problems = problemsOf(c, fakeEnvSource(env, files));
        for (const v of secrets)
          ctx.equal(has(problems, "value_and_file", v.name), true, `value_and_file for ${v.name}`);
        noCanary(ctx, problems.map((p) => p.message).join("\n"), secrets.length, "messages");
      },
    },
    {
      name: "a file var naming a missing file is file_unreadable, an empty file file_empty",
      run({ contract: c }, ctx) {
        const secrets = secretVars(c);
        const pointing = (path: string): Record<string, string> => ({
          ...switchesOn(c),
          ...Object.fromEntries(secrets.map((v) => [fileVarOf(v), path])),
        });
        const missing = problemsOf(c, fakeEnvSource(pointing(MISSING_FILE)));
        const empty = problemsOf(c, fakeEnvSource(pointing(EMPTY_FILE), { [EMPTY_FILE]: "\n" }));
        for (const v of secrets) {
          const fileVar = fileVarOf(v);
          ctx.equal(
            has(missing, "file_unreadable", fileVar),
            true,
            `file_unreadable for ${fileVar}`,
          );
          ctx.equal(has(empty, "file_empty", fileVar), true, `file_empty for ${fileVar}`);
        }
      },
    },
    {
      name: "no problem message ever shows a secret, read directly or from a file",
      run({ contract: c }, ctx) {
        const secrets = secretVars(c);
        const on = switchesOn(c);
        const direct = fakeEnvSource({
          ...on,
          ...Object.fromEntries(secrets.map((v, i) => [v.name, canary(i)])),
        });
        const files = fakeEnvSource(
          {
            ...on,
            ...Object.fromEntries(secrets.map((v, i) => [fileVarOf(v), `/keel-env-contract/${i}`])),
          },
          Object.fromEntries(secrets.map((_, i) => [`/keel-env-contract/${i}`, `${canary(i)}\n`])),
        );
        for (const [label, source] of [
          ["direct", direct],
          ["file", files],
        ] as const) {
          const r = c.load(source);
          const shown = r.ok
            ? `${JSON.stringify(r.value.values)} ${JSON.stringify(r.value.mode)}`
            : JSON.stringify(r.error.problems.map((p) => [p.kind, p.name, p.message])) +
              r.error.message;
          noCanary(ctx, shown, secrets.length, `${label}: ${r.ok ? "values" : "problems"}`);
        }
      },
    },
    {
      name: "a loaded contract wraps every secret in a Secret and lists it in secretValues()",
      run(s, ctx) {
        if (secretVars(s.contract).length === 0) return; // nothing secret to load
        for (const run of loadRuns(s))
          for (const via of ["direct", "file"] as const) {
            const label = `${via}${run.label}`;
            const env = {
              ...run.env,
              ...Object.fromEntries(
                run.secrets.map((x, i) =>
                  via === "direct" ? [x.name, x.value] : [x.fileVar, loadedPath(i)],
                ),
              ),
            };
            const files = Object.fromEntries(
              run.secrets.map((x, i) => [loadedPath(i), `${x.value}\n`]),
            );
            const r = s.contract.load(fakeEnvSource(env, files));
            if (!r.ok) {
              // Kinds and names only: a message names variables, and the kit asks for what is missing.
              ctx.equal(
                r.error.problems.map((p) => `${p.kind} ${p.name}`),
                [],
                `${label}: loads; ${loadHint(s.contract, r.error.problems, s.validEnv ?? {})}`,
              );
              continue;
            }
            const { values } = r.value;
            const shown = `${JSON.stringify(values)} ${JSON.stringify(r.value.mode)}`;
            ctx.equal(
              run.secrets.filter((x) => shown.includes(x.value)).map((x) => x.name),
              [],
              `${label}: no secret in the serialised values`,
            );
            const loaded = secretsIn(values);
            ctx.equal(loaded.length, run.secrets.length, `${label}: one Secret per secret set`);
            for (const secret of loaded) {
              // oxlint-disable-next-line typescript/restrict-template-expressions -- the case checks exactly this
              ctx.equal(`${secret}`, SECRET_TEXT, `${label}: a loaded Secret in a template`);
            }
            // What loaded was read, so a Redactor built on secretValues() knows every secret.
            const known = r.value.secretValues();
            ctx.equal(
              run.secrets.filter((x) => !known.includes(x.value)).map((x) => x.name),
              [],
              `${label}: secretValues()`,
            );
          }
      },
    },
    {
      name: "a Secret never survives JSON.stringify, inspect or a template string",
      run(_s, ctx) {
        const s = new Secret(canary(0));
        ctx.equal(s.reveal(), canary(0), "reveal");
        ctx.equal(
          JSON.stringify({ s, list: [s] }),
          `{"s":"${SECRET_TEXT}","list":["${SECRET_TEXT}"]}`,
          "JSON",
        );
        // oxlint-disable-next-line typescript/restrict-template-expressions -- the case checks exactly this
        ctx.equal(`${s}`, SECRET_TEXT, "template string");
        ctx.equal(String(s), SECRET_TEXT, "String()");
        ctx.equal(SECRET_TEXT.concat(String(s)), `${SECRET_TEXT}${SECRET_TEXT}`, "concatenation");
        const inspect: unknown = Reflect.get(s, Symbol.for("nodejs.util.inspect.custom"));
        ctx.equal(
          typeof inspect === "function" ? Reflect.apply(inspect, s, []) : inspect,
          SECRET_TEXT,
          "inspect hook",
        );
        // oxlint-disable-next-line typescript/no-misused-spread -- a spread must find nothing to copy
        noCanary(ctx, JSON.stringify({ ...s }) + Object.keys(s).join(), 1, "spread and keys");
      },
    },
    {
      name: "an envOneOf with more than one group set reports conflicting_groups naming the members",
      run({ contract: c }, ctx) {
        for (const [name, { groups }] of oneOfs(c)) {
          if (groups.size < 2) continue;
          const members = [...groups.values()].flat();
          const env = Object.fromEntries(
            members.map((v) => [v.name, v.role === "switch" ? "on" : "x"]),
          );
          const found = problemsOf(c, fakeEnvSource(env)).find(
            (p) => p.kind === "conflicting_groups" && p.name === name,
          );
          ctx.equal(found !== undefined, true, `conflicting_groups for ${name}`);
          for (const v of members)
            ctx.equal(
              found?.message.includes(v.name),
              true,
              `${name}: the message names ${v.name}`,
            );
        }
      },
    },
    {
      name: "an envOneOf with no group set reports none_of_required naming the members when required, nothing when optional",
      run({ contract: c }, ctx) {
        const problems = problemsOf(c, fakeEnvSource({}));
        for (const [name, { required, groups }] of oneOfs(c)) {
          const found = problems.find((p) => p.kind === "none_of_required" && p.name === name);
          if (!required) {
            ctx.equal(found, undefined, `${name} is optional: no none_of_required`);
            continue;
          }
          ctx.equal(found !== undefined, true, `none_of_required for ${name}`);
          for (const v of [...groups.values()].flat())
            ctx.equal(
              found?.message.includes(v.name),
              true,
              `${name}: the message names ${v.name}`,
            );
        }
      },
    },
    {
      name: "undeclared variables under the prefix are each unknown_prefixed",
      run({ contract: c }, ctx) {
        if (c.prefix === "") return;
        const names = [
          `${c.prefix}KEEL_CONTRACT_UNDECLARED_A`,
          `${c.prefix}KEEL_CONTRACT_UNDECLARED_B`,
        ];
        const problems = problemsOf(
          c,
          fakeEnvSource(Object.fromEntries(names.map((n) => [n, "1"]))),
        );
        for (const n of names)
          ctx.equal(has(problems, "unknown_prefixed", n), true, `unknown_prefixed ${n}`);
      },
    },
  ],
);

/** Runs envContractContract against an app's contract; `o.validEnv` lets a contract that needs values load. */
export const describeEnvContractConformance = (
  make: Make<AnyEnvContract>,
  api: TestApi,
  o?: EnvContractConformanceOptions,
): void => {
  const validEnv = o?.validEnv;
  runContract(
    envContractContract,
    async (): Promise<EnvContractSubject> => {
      const contract = await make();
      return validEnv === undefined ? { contract } : { contract, validEnv };
    },
    api,
    o,
  );
};

// ---- envSourceContract ----

export interface EnvSourceFixture {
  readonly env: Readonly<Record<string, string>>;
  /** File name to content; the subject decides where each file lives. */
  readonly files: Readonly<Record<string, string>>;
}

export interface EnvSourceSubject {
  readonly source: EnvSource;
  /** The path under which the source finds the fixture file `name`. */
  path(name: string): string;
  /** Restores what the subject changed: the process environment, temporary files. */
  close?(): void | Promise<void>;
}

export type EnvSourceFactory = (
  fixture: EnvSourceFixture,
) => EnvSourceSubject | Promise<EnvSourceSubject>;

async function open(
  factory: EnvSourceFactory,
  fixture: EnvSourceFixture,
  ctx: CaseContext,
): Promise<EnvSourceSubject> {
  const subject = await factory(fixture);
  ctx.onCleanup(() => subject.close?.());
  return subject;
}

export const envSourceContract: Contract<EnvSourceFactory> = defineContract<EnvSourceFactory>(
  "env-source",
  [
    {
      name: "env holds the variables given and nothing for an unset one",
      async run(factory, ctx) {
        const { source } = await open(
          factory,
          { env: { KEEL_ENV_SOURCE_A: "1", KEEL_ENV_SOURCE_B: "two words" }, files: {} },
          ctx,
        );
        ctx.equal(source.env["KEEL_ENV_SOURCE_A"], "1", "A");
        ctx.equal(source.env["KEEL_ENV_SOURCE_B"], "two words", "B");
        ctx.equal(source.env["KEEL_ENV_SOURCE_UNSET"], undefined, "unset");
      },
    },
    {
      name: "readFile returns the whole file unchanged, line breaks included",
      async run(factory, ctx) {
        const content = "line one\r\nline two\n\n";
        const s = await open(factory, { env: {}, files: { "secret.txt": content } }, ctx);
        ctx.equal(s.source.readFile(s.path("secret.txt")), { ok: true, value: content });
      },
    },
    {
      name: "readFile of a missing file is not_found, returned rather than thrown",
      async run(factory, ctx) {
        const s = await open(factory, { env: {}, files: {} }, ctx);
        const r = s.source.readFile(s.path("missing.txt"));
        ctx.equal(r.ok, false, "fails");
        ctx.equal(r.ok ? undefined : ReadFailures.is(r.error) && r.error.kind, "not_found", "kind");
      },
    },
  ],
);

/** Runs envSourceContract against an EnvSource implementation. */
export const describeEnvSourceConformance = (
  make: Make<EnvSourceFactory>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(envSourceContract, make, api, o);
