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
| `@keel-kit/env/node` | node | `processEnvSource`, `loadOrExit`, `exitWithProblems` |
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
const ReadFailures: Failures<{ not_found: {}; is_directory: {}; not_a_file: {}; permission_denied: {}; unreadable: {} }>;
interface SecretManifest { version: 1; entries: { name; fileVar; description; requiredIn: RuntimeMode[] }[] }
const secretManifestSchema: z.ZodType<SecretManifest>;   // strict
function formatProblems(problems: readonly EnvProblem[]): string;
function schemaCoversUnset(schema: z.core.$ZodType): boolean;   // it declares the unset case and succeeds on undefined (runs the schema)

// @keel-kit/env/node
function processEnvSource(): EnvSource;
function loadOrExit<S>(c: EnvContract<S>, o?: { source?: EnvSource; logger?: Logger }): Loaded<S>;
function exitWithProblems(problems: readonly EnvProblem[], o?: { logger?: Logger }): never;   // loadOrExit's failure path, for a later check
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
  `requiredIn`; elsewhere it takes `default`, else what a schema that takes the unset case makes of
  `undefined`, else `undefined`. A schema takes the unset case (`schemaCoversUnset`) when it declares it and
  then succeeds on `undefined`. It declares it when the first step to see the input is `.optional()`,
  `.nullish()`, `.default()`, `.prefault()`, `.catch()` or `z.undefined()`, looked for through pipes,
  `.nullable()`, `.readonly()`, `z.lazy()` and the options of a union; only then is it run on `undefined`
  (once when declared, and again by each load that finds the variable unset). So
  `z.string().optional().pipe(z.string().min(8))`, `z.string().default("d").pipe(z.string().min(5))` and
  `.optional().refine((v) => v !== undefined)` are required: they let `undefined` in and then refuse it, as
  does one that throws on it. A schema that merely accepts `undefined`, such as `z.coerce.string()`,
  `z.coerce.boolean()` or `z.any()`, declares nothing and is never run on it, so an unset variable is never
  coerced into `"undefined"` or `false`. Nor does a transform, which takes any input:
  `z.preprocess(trim, z.string())` stays required, and `z.preprocess(trim, z.string()).optional()` is optional
  without `trim` ever seeing the unset case. Without `requiredIn` a variable is required in every mode, unless
  a default or such a schema covers the unset case. `load()`, `vars()`, `manifest()` and `example()` all
  follow this one decision, and a load never gives `undefined` for a variable it decided must be set: a
  schema that took the unset case when declared and refuses it at a load is reported `missing`.
- **Types.** InferEnv gives a variable the schema's output type, `| undefined` when its `requiredIn` leaves
  some mode without a default. It never promises more than a load delivers: wherever a load gives
  `undefined`, the type holds it, either from that rule or because the schema's own output on `undefined` is
  part of its output type. It may promise less: a schema whose output type includes `undefined` but which a
  load treats as required still types as possibly `undefined`.
- **Defaults.** A default is a value of the schema's output, so envVar runs the schema on it and throws an
  `InvariantError` when the schema refuses it (`z.coerce.number().min(1)` with `default: 0`). Where the
  schema takes another kind of input than the default (a transform from text given a list, `z.stringbool()`
  given a boolean), zod refuses it as the wrong type, which cannot judge it, and the default is taken as
  written.
- **Booleans.** Use `z.stringbool()` for a flag: it reads `true`/`false`, `1`/`0`, `on`/`off`, `yes`/`no` in
  any case and calls anything else `invalid`. `z.coerce.boolean()` turns every non-empty string, `"false"`
  included, into `true`.
- **Mode.** `modeVar`'s value picks the RuntimeMode. Unset, or without `modeVar`, the mode is production, so
  a forgotten setting gets the strictest checks. Any other value is `invalid`.
- **Secrets.** `secret: true` wraps the value in `Secret` and lists it in the manifest. `NAME_FILE` may name a
  file holding it instead. A byte order mark at the start of the file and the line breaks at its end (`\n`,
  `\r\n` or a lone `\r`, any number of them) are dropped, as an editor or `echo` adds them; spaces and
  everything else are kept, as they may be part of the secret. Both set is `value_and_file`; an unreadable
  file is `file_unreadable` and one that holds nothing but whitespace and NUL bytes is `file_empty`, both
  named by the `_FILE` variable. `processEnvSource` reads only a regular file of at most 1 MiB: a directory or
  anything else that is not a regular file (`/dev/null`, `/dev/zero` and other devices, a FIFO, a socket) is
  `file_unreadable` (not a file), and a larger file is `file_unreadable` (unreadable), so no path makes a load
  wait or read without end. A source that throws instead of returning a `ReadFailure` gives `file_unreadable`
  (unreadable) too, and nothing of what it threw is kept. A secret takes no default, neither in its meta nor
  from its schema (`.default()`, `.catch()` throw an `InvariantError`). A secret whose schema is `.optional()`
  follows the unset rule like any variable and stays `undefined` while unset: its value is
  `Secret<T> | undefined`, never a `Secret` holding `undefined`. `NAME_FILE` is accepted for secrets only:
  `APP_PORT_FILE` for a plain `APP_PORT` is `unknown_prefixed`, and its message says so.
- **Groups.** `envGroup` is all or none. Without a switch, any member set turns it on, and every member still
  unset (and required in the mode) is `partial_group`. With a switch (on: `on`, `true`, `1`; off: `off`,
  `false`, `0`; in any case, so `TRUE` is on; unset is off), each member set while off is `stray_while_off`, and a missing member while on
  is `partial_group`. A group's value is its members, or `undefined` while off.
- **envOneOf.** At most one of its groups may be on: two or more is `conflicting_groups`, naming what is set.
  With `required: true`, none on is `none_of_required`, naming every member to choose from. The value is
  `{ which, values }`, `which` being the group's key.
- **Unknown names.** A variable that starts with a contract prefix but is not declared is
  `unknown_prefixed`: typos fail boot instead of being ignored. With an empty prefix there is no such check.
- **What never shows a secret.** A problem's message and cause, `formatProblems`, what `loadOrExit` writes to
  standard error and logs, what `keel-env` prints, and the conformance kit's labels carry no secret's value
  and no path from a `_FILE` variable. That holds for a secret set directly or through a file, for a `_FILE`
  variable an operator filled with the secret itself, for an `EnvSource` that throws, and for a schema that
  throws or returns a promise where env looks for one (see "Schemas are synchronous"), its error functions
  included. Its limits: an invalid non-secret's message is zod's issue messages as written, which a custom one
  may make quote the value; a value the app itself writes (its own log lines, a field it takes out of a
  secret, see Redaction) is the app's to hide; and the promises env does not observe are named under "Schemas
  are synchronous".
- **Messages.** An invalid secret's message gives only zod's issue codes, from zod's own closed set (an
  `addIssue` code outside it reads as `custom`); a secret's error functions never run to make a message. A
  variable whose schema throws or returns a promise, secret or not, gets a fixed text. An invalid non-secret's
  message gives zod's issue messages as they are; zod's own do not quote the input. A file problem names the
  `_FILE` variable and says why: `file_unreadable` (not found, not a file for a directory and for anything
  else that is not a regular file, no permission, unreadable), carrying a `ReadFailure` of that kind alone as
  its cause, and `file_empty`; neither repeats the path, nor the message or cause the `EnvSource` gave. Every
  other message names variables only. `formatProblems` writes a heading line,
  `environment invalid: N problems`, then one indented `kind: message` line per problem.
- **Schemas that throw.** A transform, refinement, preprocess or error function that throws (`JSON.parse` on
  bad input, say) makes its variable `invalid`, and the load goes on to report every other problem. Error
  functions run inside the same guard as the parse: zod would otherwise run them only when the messages are
  read, after the parse. The thrown error is dropped, as its message may quote the value, so the message
  says only that the schema threw. Report a bad value with `ctx.addIssue` instead, so the message says why.
- **Schemas are synchronous.** A schema with a function declared `async` (a transform, refinement, preprocess,
  `.check()`, `z.custom()`, `.catch()` or error function) is refused when declared: `envVar` throws an
  `InvariantError`, so the module fails to load. A plain function that returns a promise or any other
  thenable, from this realm or another (`vm`), and an async `superRefine`, which zod wraps, show only when
  they run: the variable is `invalid` (its schema returned a promise). env parses in zod's async mode, so a
  promise a step returns comes back to it rather than being dropped; one an error function returns is caught
  as it returns; and while the parse runs, `instanceof Promise` also collects every promise zod tests. A
  thenable zod takes for a value is looked for in the parsed value: the value itself and, down to 8 levels
  below it (`THENABLE_SEARCH_DEPTH` in the source), the entries of an array, a plain object and an `Error`
  (string and symbol keys, enumerable or not, its `cause` among them) and the keys and values of a `Map` and
  the members of a `Set`. A getter is never run to look. Each one found is observed, so its rejection is never
  reported as unhandled, in `load()`, `loadOrExit`, `keel-env check` and the conformance kit alike. The
  limits: where the runtime freezes its intrinsics (`node --frozen-intrinsics`), that last net is off, so a
  promise a schema creates and zod drops cannot be observed; such a schema is still reported invalid. zod 4.6
  drops none of the promises its steps return in async mode, so none is known. An error function on a schema
  definition the app has frozen cannot be watched, so a promise it returns is not observed either. A promise
  the app's code makes and hands to no one is out of anyone's reach. Nothing else in the parsed value is
  looked into, and nothing deeper: a value a schema builds (a class instance such as a client object, a
  closure, a proxy) is the app's, and so is a promise the app starts inside it, which the app must handle. A
  secret's schema should return data, not live objects.
- **Default types.** A default may be written as a literal of the schema's output, arrays and objects
  included: `envVar(z.string().transform((s) => s.split(",")), { description, default: ["a"] })` types its
  value as `string[]`.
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
import { createLogger } from "@keel-kit/log/pino";   // needs pino; without it, createJsonLogger from @keel-kit/log/json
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

`keel-env --version` prints the installed package version without loading a contract.

```sh
keel-env example  ./src/env.ts                 # .env.example on stdout
keel-env manifest ./src/env.ts                 # SecretManifest JSON
keel-env check    ./src/env.ts --export env    # load process.env: exit 0, or 1 with every problem
```

With `--export`, the named export is used and nothing else. Without it, the module's default export is used,
else its only contract export.
Exit 2 is a usage error, a module that fails to load or throws, or a module without one clear contract. An
error the module's code throws, as it loads or from the contract's own methods, is named by its name and
Node error code alone (`the module failed to load: SyntaxError`), never its message, which may quote the
environment (`JSON.parse` of a variable does); a name or code without the standard shape is not shown
either. A second line says to run the module with node directly to see the full error. Run a TypeScript
module on a Node that strips types.

## Seams

- **EnvSource** is the seam this package owns; `keel.seams` is `["env-source"]`. `processEnvSource()` copies
  `process.env` when called and reads files from disk; `fakeEnvSource(env, files?)` in `./testing/env-source`
  reads from records. `load` checks the shape first: a source without an `env` record or a `readFile`
  function (a `get` function, or `process.env` itself) throws an InvariantError that names the
  `{ env, readFile }` shape and what is missing, and points to these two. Both sources pass `envSourceContract`, run by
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
  with the kind and name of each problem; the label says which to give: values for the non-secret variables,
  or, when a secret's schema rejected its value, a value for that secret, saying whether the rejected value
  was the kit's own or the one `validEnv` gave. A schema that returned a promise is named as the cause
  instead, as no value makes it load.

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
  schema kinds left unset (preprocess stays required; `.optional()` or `.default()` piped into a check that
  refuses it, a refinement that refuses undefined, nullish and union variants), load, `vars()`, `manifest()`
  and `example()` agreeing on such a schema, the mode rules, secret files (a byte order mark, line breaks, a
  lone CR, NUL bytes, both set, missing, empty, a `_FILE` variable holding the secret never echoed in a
  message or cause, a source that throws or returns no text, `_FILE` only for secrets), schemas that throw
  (invalid, the other problems kept, no value anywhere in the result), schemas that return a promise (invalid,
  no unhandled rejection, async functions refused when declared), error functions that throw or return a
  promise (a secret's never run, a non-secret's and the global ones run inside the guard, inside a `.catch()`
  too), thenables from another realm or made by hand, a promise in a Map, a Set, under a symbol key, in an
  Error and at the stated depth, and, as the stated limit, one in a class instance or deeper that loads, an
  issue code set to the value, switched and unswitched groups, envOneOf conflict, none and choice, unknown
  names under merged prefixes, the declaration bugs that throw, a default its schema refuses among them, and
  a source of the wrong shape refused with a message naming the EnvSource shape.
- `test/kit.test.ts`: the conformance kit fails a contract broken in the way each case guards: no
  `none_of_required`, one for an optional envOneOf, an empty `secretValues()`, a secret loaded as its plain
  value, and a contract it cannot load, with the hints for a secret whose schema rejects the kit's value, for
  a value given in `validEnv` that the secret's schema rejects, and for a schema that returns a promise; and
  it runs every case over a secret whose error function throws or rejects without crashing or showing a
  value.
- `test/example.test.ts`: golden `example()` and `manifest()` texts, quoting, and the strict manifest schema.
- `test/types.test.ts`: InferEnv for each kind of variable, group and envOneOf, schemas that let undefined in
  and then refuse it, merged shapes, array and object defaults written as literals, and the type errors (wrong
  default, a wrong element type, a Secret used as its string, a possibly unset value used as set).
- `test/node.test.ts`: `util.inspect` of a Secret, `processEnvSource` file failures (a device or FIFO is
  `not_a_file`, a file over 1 MiB `unreadable`) and its copy of the environment, and `loadOrExit` run in a
  child process, a throwing secret schema included (no value on standard error or in the log lines), `load()`
  and `loadOrExit` in a child process over schemas that return a promise or throw (no value on standard output
  or error), and over the guard cases, each with the canary `guard-canary-9Kd3`: a `_FILE` variable holding
  the secret, error functions that throw or reject, another realm's promise and an issue code set to the
  value, plus a run under `--frozen-intrinsics`.
- `test/bin.test.ts`: `keel-env` spawned with `--conditions=keel-source`: example, manifest, check, the
  usage errors, check over schemas that return a promise or throw, or that are async (exit 2), an import
  error and a throwing contract method named without their message, and check over the guard cases.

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
- A first step that lets `undefined` in says nothing about the whole schema: `.optional().pipe(min(8))`
  refuses it. Decide "may stay unset" in one place, from the declaration and a run on `undefined`, and have
  the loader, the manifest and the example ask that one place.
- zod runs error functions when an issue's message is made, which happens after a plain parse returns and
  inside a `.catch()`. Guard them like the parse, and never make a secret's messages at all.
- A `_FILE` variable is where an operator pastes the secret by mistake. Never echo its value.
- An error from the app's module may quote the environment. A tool that loads it prints the error's name,
  not its message.
- A file written by an editor or `echo` ends in a line break that is not part of the secret.
- An unset mode is safest read as production: a forgotten setting then gets the strictest checks.
- Decide whether a variable may be unset from the schema's declared optionality, not from parsing
  `undefined`: coercing schemas accept it and invent `"undefined"` or `false`.
- A conformance check that skips when its precondition is missing can never fail. The kit asserts the
  precondition (the contract loads, the envOneOf is required) and is itself tested against broken contracts.
- Under `isolatedDeclarations` an exported contract needs its shape type written out. Write shapes as type
  aliases: an object type alias satisfies an index signature, an interface does not.
