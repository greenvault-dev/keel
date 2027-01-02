# @keel-kit/env

## 0.1.0

### Minor Changes

- f94b114: First release of env: an app declares its environment once as zod schemas with envVar, envGroup and envOneOf,
  and loads it from any EnvSource with every problem reported at once. Secrets load as Secret, which never
  prints its value, and also accept a file named by `NAME_FILE`. The same declaration writes `.env.example` and
  a SecretManifest. `./node` adds processEnvSource and loadOrExit, the keel-env bin prints the example and
  manifest or checks the environment, and `./testing` ships the env-contract and env-source contracts with
  fakeEnvSource. A schema whose transform, refinement or error function throws makes its variable invalid,
  never carries the thrown message, and leaves every other problem reported; a secret's error functions never
  run to make a message, and its message lists only zod's own issue codes. A schema with an async function is
  refused when declared; one that returns a promise or any thenable at run time, from any realm, as its
  value or inside the arrays, plain objects, Errors, Maps and Sets of its value down to a stated depth, makes
  its variable invalid, and the promise is observed so it never rejects unhandled. A variable may stay unset only
  when its schema's first step on the input declares the unset case (.optional(), .nullish(), .default(),
  .prefault(), .catch() or z.undefined()) and the whole schema then succeeds on undefined, so a preprocess, and
  `.optional().pipe(z.string().min(8))`, stay required; load, manifest, example and InferEnv follow that one
  decision. A default its own schema refuses is refused when declared. A secret file loses a leading byte order
  mark and its final line breaks, and one holding only whitespace or NUL bytes is empty. processEnvSource
  reads only a regular file of at most 1 MiB, so a device, a FIFO or a huge file is unreadable rather than a
  hang, and a source that throws is taken as unreadable with nothing of the error kept. A default written as
  an array or object literal types its variable as the schema's output. No problem message or
  cause repeats the path a `_FILE` variable holds, and keel-env names an error the app's module throws by its
  name and code alone. A source that is not an EnvSource, such as an object with a `get` function or
  `process.env` itself, is refused when loaded with a message naming the `{ env, readFile }` shape, what is
  missing, and processEnvSource and fakeEnvSource.
  
  `./node` exports `exitWithProblems`, the failure path of `loadOrExit` (log `env.invalid`, write the report to
  standard error, exit 1), for problems a check after the load finds.
- 68a0f80: Run any CLI with `--version` to print the version of the installed package that provides it. UX coverage reports and dashboards now identify the tool version that generated them.

### Patch Changes

- cda4090: Add npm keywords and describe the published package in the README.
- Updated dependencies [f94b114]
- Updated dependencies [5469af0]
- Updated dependencies [0279e78]
- Updated dependencies [a221445]
- Updated dependencies [0279e78]
- Updated dependencies [cda4090]
- Updated dependencies [f38e2bf]
- Updated dependencies [5469af0]
- Updated dependencies [5469af0]
  - @keel-kit/base@0.1.0
  - @keel-kit/contract-kit@0.1.0
  - @keel-kit/result@0.1.0
  - @keel-kit/log@0.1.0
