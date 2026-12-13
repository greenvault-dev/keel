# @keel-kit/contract-kit

## Purpose

The one form of every conformance kit in keel. A contract is a list of named cases that run against any
implementation of a seam, real or fake, under the test runner the caller passes in, with that runner's own deep
equality. The owner of a seam writes the contract once; every implementation, and every fake, runs the same
cases. That is how a fake is kept from drifting away from the real thing.

## Install

```sh
pnpm add -D @keel-kit/contract-kit
pnpm add -D vitest@5          # only if you use the ./vitest binding
```

Pin exact versions in applications. Available once keel's packages are published. Node 22.18 or newer.

The `./vitest` binding needs Vitest 5 (peer range `^5.1.2`). A project on Vitest 4 or older gets a peer
conflict on install (`ERESOLVE` from npm): upgrade Vitest, or use the `./node-test` binding instead.

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/contract-kit` | neutral | nothing |
| `@keel-kit/contract-kit/vitest` | node | `vitest` (optional peer) |
| `@keel-kit/contract-kit/node-test` | node | `node:test`, `node:assert` |

A project that tests with `node:test` only needs nothing else installed: the root and `./node-test` never load
Vitest.

## API

```ts
interface CaseContext {
  readonly signal: AbortSignal;                       // aborted on the runner's timeout and once the case ends
  onCleanup(fn: () => void | Promise<void>): void;    // run after the case, reverse order, awaited, also on throw
  equal(actual: unknown, expected: unknown, label?: string): void;   // the runner's deep equality
}
interface ContractCase<S> { readonly name: string; run(subject: S, ctx: CaseContext): void | Promise<void> }
interface Contract<S> { readonly name: string; readonly cases: readonly ContractCase<S>[] }
function defineContract<S>(name: string, cases: readonly ContractCase<S>[]): Contract<S>;

interface TestApi {
  readonly runner: "vitest" | "node-test";
  describe(name: string, fn: () => void): unknown;
  it(name: string, fn: (signal: AbortSignal) => Promise<void>, timeoutMs?: number): unknown;
  skip(name: string, reason: string): unknown;
  equal(actual: unknown, expected: unknown, label?: string): void;
}
type VitestApi = TestApi & { readonly runner: "vitest" };
interface Skip { readonly case: string; readonly reason: string }
interface RunOptions { readonly label?: string; readonly skip?: readonly Skip[]; readonly timeoutMs?: number }
function runContract<S>(contract: Contract<S>, make: () => S | Promise<S>, api: TestApi, options?: RunOptions): void;
class ContractDefinitionError extends Error { readonly name: "ContractDefinitionError" }

// @keel-kit/contract-kit/vitest     export const vitestApi: VitestApi;
// @keel-kit/contract-kit/node-test  export const nodeTestApi: TestApi & { readonly runner: "node-test" };
```

`runContract` registers one suite, titled with the contract name and the label, and one test per case:

- `make` is called once for every case that runs, so each case gets a fresh subject. It is never called for a
  skipped case.
- Each case gets its own signal. The runner aborts it when `timeoutMs` passes, and the case's signal is aborted
  in any case once the case has ended, so work a case started can stop.
- Cleanups run after the case in reverse order of registration, each awaited, also when the case threw. The
  case's own error is reported first; a failing cleanup fails the case too.
- A skip names a case and gives a reason; the runner reports the case as skipped with that reason. Vitest's
  skip takes no reason, so the Vitest binding writes it into the title: `<name> [skipped: <reason>]`.
- A failing `equal` reports its label under both runners.

Definition mistakes throw a `ContractDefinitionError` while the suite is collected, so the whole test file
fails: a blank contract name, a blank or duplicate case name, a skip that names no case of the contract, a skip
with a blank reason.

### Owning a seam

The owner of a seam exports the contract and a thin wrapper from its `./testing` subpath. The wrapper always
takes `(make, api, o?)` in that order:

```ts
// clock-owner/src/testing.ts
import { type Contract, defineContract, type RunOptions, runContract, type TestApi } from "@keel-kit/contract-kit";
import type { Clock } from "./index.ts";

export const clockContract: Contract<Clock> = defineContract<Clock>("clock", [
  {
    name: "never goes backwards",
    run(clock, ctx) {
      const first = clock.now();
      ctx.equal(clock.now() >= first, true, "second reading");
    },
  },
]);

export const describeClockConformance = (
  make: () => Clock | Promise<Clock>,
  api: TestApi,
  o?: RunOptions,
): void => runContract(clockContract, make, api, o);
```

A suite that needs a browser, a device or a real engine accepts `VitestApi` instead of `TestApi`; passing
`nodeTestApi` to it is then a compile error.

### Running a contract

Under Vitest, in any `*.test.ts` file:

```ts
import { vitestApi } from "@keel-kit/contract-kit/vitest";
import { describeClockConformance } from "clock-owner/testing";
import { systemClock } from "../src/clock.ts";

describeClockConformance(() => systemClock, vitestApi, { label: "system clock" });
```

Under `node:test`, run with `node --test`:

```ts
import { nodeTestApi } from "@keel-kit/contract-kit/node-test";
import { describeClockConformance } from "clock-owner/testing";
import { makeFakeClock } from "../src/fake-clock.ts";

describeClockConformance(() => makeFakeClock(), nodeTestApi, {
  label: "fake clock",
  skip: [{ case: "never goes backwards", reason: "the fake is set by hand" }],
  timeoutMs: 2_000,
});
```

## Seams

The runner, as `TestApi`. The package is the form itself, so it declares no seam of its own and has no
`./testing` subpath.

## Testing

- `test/define.test.ts`: `defineContract` rejects blank and duplicate names; `runContract` registers one test
  per case and a skip with its reason, never calls `make` while registering, and rejects an unknown skip and a
  blank reason.
- `test/api-types.test.ts`: type-level checks, verified by `tsc`: a `VitestApi`-only wrapper rejects
  `nodeTestApi`, a case's subject and context are typed from the contract, a skip needs a reason.
- `test/runners.test.ts` runs the sample contract in `test/fixtures` through both bindings, each fixture file in
  its own `vitest run` or `node --test` process, and checks exit codes and output: a passing run with a skip,
  `make` once per case and cleanups in reverse; a throwing case, a failing `equal` with its label and a timeout
  that aborts the case signal; an unknown skip; a blank reason. The fixtures that fail on purpose sit outside
  the workspace's test globs.

## Lessons

- The runner's per-test signal is passed to the case. A neutral package may not start timers, so the runner's
  own timeout is the only way to stop a hung case; both runners abort that signal when the timeout passes.
- On Node 22, `node:test` does not hold the event loop open for its own timeout. A case that waits on nothing
  but a promise is then cancelled when the loop drains, not timed out; it still fails. A case waiting on real
  I/O times out and sees its signal abort, as on later Node versions.
- `node:test` reporters print `error.stack`, which is captured when the error is built. The `node:test` binding
  writes the label into the stack as well as the message; passing it as the assertion message would replace
  the diff.
- A skip is reported as a skipped test, never left out: a case that silently disappears reads as a pass.
- Definition errors throw while the suite is collected. Vitest reports them as a failed suite and `node:test`
  as a failed file, not as a named test.
- A project that uses both runners keeps their files apart by name, for example `*.test.ts` for Vitest and
  `*.node.ts` for `node:test`, and passes the files to `node --test` explicitly. A bare `node --test` also
  loads the Vitest files, which fail outside Vitest.
- To check that a project without Vitest can load the root and `./node-test`, use a folder with no Vitest in
  any parent `node_modules`: module resolution walks up, so the check passes falsely anywhere else.
- Recorded exception to the error rule: keel code throws only `InvariantError`, which `@keel-kit/result` owns.
  This package depends on nothing, so definition mistakes throw its own `ContractDefinitionError` instead.
