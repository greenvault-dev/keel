# @keel-kit/env

## Purpose

An app declares its environment once, as zod schemas plus metadata, and loads it at boot. A load reads every
variable and secret file and reports every problem at once, so one failed boot names everything to fix. The
same declaration writes `.env.example` and a neutral `SecretManifest` for deploy tooling. Every secret
variable also accepts `NAME_FILE`, a path to a file holding it, and a secret is loaded as a `Secret` that
never prints its value. Packages that read env export prefix-taking fragments that the app merges into its
own contract.

## Install

```sh
pnpm add @keel-kit/env @keel-kit/result @keel-kit/log @keel-kit/base zod
pnpm add -D @keel-kit/contract-kit   # only for the contracts in @keel-kit/env/testing
```

Pin exact versions in applications; inside keel these are caret peers. `@keel-kit/contract-kit` is an
optional peer: only `./testing` imports it. Available once keel's packages are published. Node 22.18 or newer.

| Entry | Platform | What |
|---|---|---|
| `@keel-kit/env` | neutral | the declaration, loading from any `EnvSource`, `Secret`, the failures and the manifest |
| `@keel-kit/env/node` | node | `processEnvSource`, `loadOrExit` |
| `@keel-kit/env/testing` | neutral | `envContractContract`, `envSourceContract` and their `describe…Conformance` wrappers |
| `@keel-kit/env/testing/env-source` | neutral | `fakeEnvSource` |
| `keel-env` (bin) | node | `example`, `manifest` and `check` for a module that exports a contract |

## API

```ts
// @keel-kit/env
const RUNTIME_MODES = ["development", "test", "production"] as const;
type RuntimeMode = (typeof RUNTIME_MODES)[number];
class Secret<T = string> { constructor(v: T); reveal(): T; toString(): "[secret]"; toJSON(): "[secret]" } // util.inspect too

interface VarMeta<T> { description: string; example?: string; default?: T; secret?: boolean; requiredIn?: readonly RuntimeMode[] }
function envVar<T>(schema: z.ZodType<T>, meta: VarMeta<T>): VarSpec<T, IsSecret, MayBeUndefined>;
function envGroup<S extends VarRecord>(g: { group: string; switch?: string; vars: S }): VarGroup<S>;
function envOneOf<G extends GroupRecord, R extends boolean>(o: { name: string; groups: G; required: R }): OneOf<G, R>;
type EnvShape = { readonly [key: string]: VarSpec | VarGroup | OneOf };
type InferEnv<S extends EnvShape>;     // the loaded values of a shape

interface EnvSource { env: Readonly<Record<string, string | undefined>>; readFile(path: string): Result<string, ReadFailure> }
interface Loaded<S> { values: InferEnv<S>; mode: RuntimeMode; secretValues(): readonly string[] }
interface EnvContract<S> {
  readonly prefix: string;
  load(source: EnvSource): Result<Loaded<S>, EnvFailure>;
  example(): string;                   // .env.example text
  manifest(): SecretManifest;
  merge<T>(other: EnvContract<T>): EnvContract<S & T>;
  vars(): readonly EnvVarInfo[];       // every variable read: name, role, secret, fileVar, requiredIn, group, oneOf, oneOfRequired
}
function defineEnv<S extends EnvShape>(o: { prefix: string; vars: S; modeVar?: string }): EnvContract<S>;

const EnvProblems: Failures<{ missing; invalid; value_and_file; file_unreadable; file_empty; partial_group;
  stray_while_off; conflicting_groups; none_of_required; unknown_prefixed }>;   // each { name: string }
const EnvFailures: Failures<{ env_invalid: { problems: EnvProblem[] } }>;
const ReadFailures: Failures<{ not_found: {}; is_directory: {}; permission_denied: {}; unreadable: {} }>;
interface SecretManifest { version: 1; entries: { name; fileVar; description; requiredIn: RuntimeMode[] }[] }
const secretManifestSchema: z.ZodType<SecretManifest>;   // strict
function formatProblems(problems: readonly EnvProblem[]): string;
function schemaCoversUnset(schema: z.core.$ZodType): boolean;   // the input side starts with .optional(), .nullish(), .default(), .prefault() or .catch()

// @keel-kit/env/node
function processEnvSource(): EnvSource;
function loadOrExit<S>(c: EnvContract<S>, o?: { source?: EnvSource; logger?: Logger }): Loaded<S>;
```

### Declaring

```ts
import { defineEnv, envGroup, envVar } from "@keel-kit/env";
import { loadOrExit } from "@keel-kit/env/node";
import { z } from "zod";

export const env = defineEnv({
  prefix: "APP_",
  modeVar: "NODE_ENV",
  vars: {
    PORT: envVar(z.coerce.number().int(), { description: "Port the server listens on.", default: 3000 }),
    ORIGIN: envVar(z.url(), { description: "Public origin.", requiredIn: ["production"] }),
    DATABASE_URL: envVar(z.string(), { description: "Database URL.", secret: true }),
    push: envGroup({ group: "push", switch: "PUSH", vars: {
      VAPID_PUBLIC_KEY: envVar(z.string(), { description: "Web Push public key." }),
      VAPID_PRIVATE_KEY: envVar(z.string(), { description: "Web Push private key.", secret: true }),
    } }),
  },
});

const { values, mode, secretValues } = loadOrExit(env, { logger });
values.PORT;                    // number
values.ORIGIN;                  // string | undefined
values.DATABASE_URL.reveal();   // string; values.DATABASE_URL itself prints "[secret]"
values.push?.VAPID_PRIVATE_KEY; // Secret | undefined: the group is on or off as a whole
```

- **Names.** A variable's env name is the contract prefix plus its key: `APP_PORT`, and its value is
  `values.PORT`. Group and envOneOf keys only structure `values`; their members are flat env names too.
  `modeVar` is a full name. Names are letters, digits and `_`; a name or key declared twice is a bug and
  throws an `InvariantError`.
- **Unset.** An empty variable counts as unset. An unset variable is a problem (`missing`) in the modes of
  `requiredIn`; elsewhere it takes `default`, else whatever a schema that declares the unset case makes of
  `undefined`, else `undefined`. A schema declares it when the first step to see the input is `.optional()`,
  `.nullish()`, `.default()`, `.prefault()` or `.catch()` (`schemaCoversUnset`), looked for through pipes,
  `.nullable()`, `.readonly()`, `z.lazy()` and the options of a union. A schema that merely accepts
  `undefined`, such as `z.coerce.string()`, `z.coerce.boolean()` or `z.any()`, declares nothing, so an unset
  variable is never coerced into `"undefined"` or `false`. Nor does a transform, which takes any input:
  `z.preprocess(trim, z.string())` stays required, and `z.preprocess(trim, z.string()).optional()` is optional
  without `trim` ever seeing the unset case. Without `requiredIn` a variable is required in every mode, unless
  a default or such a schema covers the unset case. InferEnv adds `| undefined` exactly when some mode leaves
  the value unset.
- **Booleans.** Use `z.stringbool()` for a flag: it reads `true`/`false`, `1`/`0`, `on`/`off`, `yes`/`no` in
  any case and calls anything else `invalid`. `z.coerce.boolean()` turns every non-empty string, `"false"`
  included, into `true`.
- **Mode.** `modeVar`'s value picks the RuntimeMode. Unset, or without `modeVar`, the mode is production, so
  a forgotten setting gets the strictest checks. Any other value is `invalid`.
- **Secrets.** `secret: true` wraps the value in `Secret` and lists it in the manifest. `NAME_FILE` may name a
  file holding it instead; the final line breaks of the file are dropped. Both set is `value_and_file`; an
  unreadable file is `file_unreadable` and an empty one `file_empty`, both named by the `_FILE` variable. A
  secret takes no default, neither in its meta nor from its schema (`.default()`, `.catch()` throw an
  `InvariantError`). A secret whose schema is `.optional()` follows the unset rule like any variable and stays
  `undefined` while unset: its value is `Secret<T> | undefined`, never a `Secret` holding `undefined`.
  `NAME_FILE` is accepted for secrets only: `APP_PORT_FILE` for a plain `APP_PORT` is `unknown_prefixed`, and
  its message says so.
- **Groups.** `envGroup` is all or none. Without a switch, any member set turns it on, and every member still
  unset (and required in the mode) is `partial_group`. With a switch (on: `on`, `true`, `1`; off: `off`,
  `false`, `0`; in any case, so `TRUE` is on; unset is off), each member set while off is `stray_while_off`, and a missing member while on
  is `partial_group`. A group's value is its members, or `undefined` while off.
- **envOneOf.** At most one of its groups may be on: two or more is `conflicting_groups`, naming what is set.
  With `required: true`, none on is `none_of_required`, naming every member to choose from. The value is
  `{ which, values }`, `which` being the group's key.
- **Unknown names.** A variable that starts with a contract prefix but is not declared is
  `unknown_prefixed`: typos fail boot instead of being ignored. With an empty prefix there is no such check.
- **Messages** never carry a secret's value: an invalid secret's message gives only zod's issue codes, and a
  variable whose schema throws or returns a promise, secret or not, gets a fixed text. An invalid non-secret's message gives
  zod's issue messages as they are; zod's own do not quote the input, but a custom one (`error: (i) => …`)
  may, and is shown as written. `file_unreadable` and `file_empty` give the path the `_FILE` variable names.
  Every other message names variables only. `formatProblems` writes a heading line,
  `environment invalid: N problems`, then one indented `kind: message` line per problem.
- **Schemas that throw.** A transform, refinement or preprocess that throws (`JSON.parse` on bad input, say)
  makes its variable `invalid`, and the load goes on to report every other problem. The thrown error is
  dropped, as its message may quote the value, so the message says only that the schema threw. Report a bad
  value with `ctx.addIssue` instead, so the message says why.
- **Schemas are synchronous.** A schema with a function declared `async` (a transform, refinement,
  preprocess, `.check()`, `z.custom()` or `.catch()`) is refused when declared: `envVar` throws an
  `InvariantError`, so the module fails to load. A plain function that returns a promise, and an async
  `superRefine`, which zod wraps, show only when they run: the variable is `invalid` (its schema returned a
  promise), and the promise zod leaves behind is observed, so its rejection is never reported as unhandled and
  nothing reaches standard error, in `load()`, `loadOrExit`, `keel-env check` and the conformance kit alike.
- **Fragments and merge.** A package that reads env exports `xEnv(prefix): EnvContract<XShape>`; the app
  writes `appEnv.merge(mailEnv("APP_MAIL_"))`. Each merged contract keeps its prefix, and the unknown check
  runs under every prefix. Merging takes contracts made by `defineEnv`; two different mode variables are a bug.
- **`loadOrExit`** logs `env.loaded` with the mode and prefix on success. On failure it writes every problem
  to standard error, logs `env.invalid` with each problem's kind and name, and exits 1.
- **Redaction.** `secretValues()` lists each loaded secret's text as read and, when the schema parses it to a
  different string, that string. Pass it to log's `createRedactor({ exact })` so those texts never reach a log
  line. Anything else the schema derives is not in the list: a field taken out of a JSON secret is logged in
  clear unless the app adds it. The logger exists before the load, so `exact` reads the list lazily; it is
  called on every line, and before the load returns there is nothing to hide:

```ts
import { createLogger } from "@keel-kit/log/pino";   // needs pino; the root of @keel-kit/log has no logger
import { createRedactor } from "@keel-kit/log/redact";

let secrets: readonly string[] = [];
const logger = createLogger({ service: "api", redact: createRedactor({ exact: () => secrets }) });
const loaded = loadOrExit(env, { logger });
// With a secret SERVICE_ACCOUNT whose schema parses JSON text into { client_email, private_key }, the text
// is listed and the key taken out of it is not: add it.
const { private_key } = loaded.values.SERVICE_ACCOUNT.reveal();
secrets = [...loaded.secretValues(), private_key];
```

### example() and manifest()

`example()` writes one block per variable: the description, a line of facts (secret, required in which
modes, default), then `NAME=value`, showing `example` or the default. A secret's line never has a value, not
even its declared example. Group members and switches are commented out, so copying the file turns no
group on. `manifest()` lists every secret with its `_FILE` variable, description and `requiredIn`; a group
member's `requiredIn` is empty, because its group may be off.

### keel-env

```sh
keel-env example  ./src/env.ts                 # .env.example on stdout
keel-env manifest ./src/env.ts                 # SecretManifest JSON
keel-env check    ./src/env.ts --export env    # load process.env: exit 0, or 1 with every problem
```

With `--export`, the named export is used and nothing else. Without it, the module's default export is used,
else its only contract export.
Exit 2 is a usage error or a module without one clear contract. Run a TypeScript module on a Node that strips
types.

## Seams

- **EnvSource** is the seam this package owns; `keel.seams` is `["env-source"]`. `processEnvSource()` copies
  `process.env` when called and reads files from disk; `fakeEnvSource(env, files?)` in `./testing/env-source`
  reads from records. Both pass `envSourceContract`, run by
  `describeEnvSourceConformance(make, api, o?)`, whose subject is a factory from
  `{ env, files }` to `{ source, path(name), close? }`.
- **envContractContract** runs against any app's contract through
  `describeEnvContractConformance(make, api, o?)`. `make` returns the contract itself and `o.validEnv` the
  values it needs; the wrapper builds the subject the contract runs against, `EnvContractSubject`
  (`{ contract, validEnv? }`), which only a caller of `runContract` writes by hand. The cases: every secret var is in the manifest and nothing else is,
  `example()` names every variable and never gives a secret a value, `value_and_file`, `file_unreadable` and
  `file_empty` for every secret, no problem message ever contains a secret (read directly or from a file), a
  loaded contract wraps every secret in a `Secret` that templates as `[secret]`, keeps it out of the
  serialised values and lists it in `secretValues()`, a `Secret` never survives `JSON.stringify`,
  `util.inspect` or a template string, each envOneOf reports `conflicting_groups` naming its members and, when
  required, `none_of_required` naming them (an optional one reports nothing), and undeclared prefixed names
  are each `unknown_prefixed`.
- The loading case needs the contract to load. `o.validEnv` gives a valid value for every non-secret variable,
  group members and every envOneOf group's members included. The kit turns every switch on, picks each group
  of an envOneOf in turn (one load per group of the widest envOneOf) and sets every secret itself, directly
  and as a file; it uses a secret's value from `validEnv` only when given, for a secret whose schema rejects
  the kit's own value, and that value must appear nowhere else. A contract that does not load fails the case
  with the kind and name of each problem; the label says which to give: values for the non-secret
  variables, or, when a secret's schema rejected the kit's value, a value for that secret. A schema that
  returned a promise is named as the cause instead, as no value makes it load.

```ts
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeEnvContractConformance } from "@keel-kit/env/testing";
import { env } from "../src/env.ts";

describeEnvContractConformance(() => env, vitestApi, {
  validEnv: { APP_ORIGIN: "https://app.example.com", APP_VAPID_PUBLIC_KEY: "public-key" },
});
```

- The app supplies the prefix and every variable name; logging comes in as `logger?: Logger`.

## Testing

- `test/env.contract.test.ts`: the sample contract, a merged contract and a fragment pass
  `envContractContract`; `fakeEnvSource` and `processEnvSource` pass `envSourceContract`.
- `test/load.test.ts`: every problem at once in declaration order, empty as unset, `requiredIn` with a default
  and a schema's own undefined, a coercing schema left unset as `missing`, an optional secret, a table of
  schema kinds left unset (preprocess stays required), the mode rules, secret files (line breaks, both set,
  missing, empty, `_FILE` only for secrets), schemas that throw (invalid, the other problems kept, no value
  anywhere in the result), schemas that return a promise (invalid, no unhandled rejection, async functions
  refused when declared),
  switched and unswitched groups, envOneOf conflict, none and choice, unknown names under
  merged prefixes, and the declaration bugs that throw.
- `test/kit.test.ts`: the conformance kit fails a contract broken in the way each case guards: no
  `none_of_required`, one for an optional envOneOf, an empty `secretValues()`, a secret loaded as its plain
  value, and a contract it cannot load, with the hint for a secret whose schema rejects the kit's value and
  the one for a schema that returns a promise.
- `test/example.test.ts`: golden `example()` and `manifest()` texts, quoting, and the strict manifest schema.
- `test/types.test.ts`: InferEnv for each kind of variable, group and envOneOf, merged shapes, and the type
  errors (wrong default, a Secret used as its string, a possibly unset value used as set).
- `test/node.test.ts`: `util.inspect` of a Secret, `processEnvSource` file failures and its copy of the
  environment, and `loadOrExit` run in a child process, a throwing secret schema included (no value on
  standard error or in the log lines), and `load()` and `loadOrExit` in a child process over schemas that
  return a promise or throw (no value on standard output or error).
- `test/bin.test.ts`: `keel-env` spawned with `--conditions=keel-source`: example, manifest, check, the
  usage errors, and check over schemas that return a promise or throw, or that are async (exit 2).

## Lessons

- Report every problem at once. A boot that stops at the first missing setting costs a deploy per setting.
- A secret read from a mounted file is the norm; giving every secret variable a `NAME_FILE` twin, and
  refusing both at once, beats coding the file read once per secret.
- A setting present while its feature is switched off is an error, not something to ignore: it means the
  operator expected the feature to run.
- A feature must not switch itself off silently because one of its settings is missing. Declare the settings
  as a group and let boot fail with the missing names.
- Keep each variable's description in the declaration, so the example file and the secret list are
  generated rather than written by hand and left to drift.
- Messages name the variable, never its value: a wrong secret in a log is still a secret.
- zod's safeParse still lets a transform or refinement throw, and the thrown message may quote the value
  (`JSON.parse` does). Catch it, report the variable as invalid and drop the error.
- zod's safeParse meets an async step by throwing and dropping the promise, which then rejects unobserved
  and Node prints its error, value and all. Refuse what can be seen as async when declared, and observe every
  promise the parse meets.
- zod marks a transform as accepting a missing input, so a preprocess looks optional. Decide optionality
  from the first step to see the input, and let a transform declare nothing.
- A file written by an editor or `echo` ends in a line break that is not part of the secret.
- An unset mode is safest read as production: a forgotten setting then gets the strictest checks.
- Decide whether a variable may be unset from the schema's declared optionality, not from parsing
  `undefined`: coercing schemas accept it and invent `"undefined"` or `false`.
- A conformance check that skips when its precondition is missing can never fail. The kit asserts the
  precondition (the contract loads, the envOneOf is required) and is itself tested against broken contracts.
- Under `isolatedDeclarations` an exported contract needs its shape type written out. Write shapes as type
  aliases: an object type alias satisfies an index signature, an interface does not.
