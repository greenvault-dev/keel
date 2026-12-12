---
"@keel-kit/env": minor
---

First release of env: an app declares its environment once as zod schemas with envVar, envGroup and envOneOf,
and loads it from any EnvSource with every problem reported at once. Secrets load as Secret, which never
prints its value, and also accept a file named by `NAME_FILE`. The same declaration writes `.env.example` and
a SecretManifest. `./node` adds processEnvSource and loadOrExit, the keel-env bin prints the example and
manifest or checks the environment, and `./testing` ships the env-contract and env-source contracts with
fakeEnvSource. A schema whose transform or refinement throws makes its variable invalid, never
carries the thrown message, and leaves every other problem reported.
