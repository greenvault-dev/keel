# @keel-kit/structured-call

## Purpose

Run one model call or a batch under a shared concurrency limit, deadline and retry policy. Every accepted answer passes the caller's Zod schema and comes from the requested model. Use an API-key client or a backend that can prove the required isolation.

## Install

Install `@keel-kit/structured-call` and its peers `@keel-kit/agent-contract`, `@keel-kit/base`, `@keel-kit/log`, `@keel-kit/model-budget`, `@keel-kit/result` and `zod`. Add `@keel-kit/contract-kit` to run the contracts. All entry points are platform-neutral.

## API

This example exercises both call shapes locally. The first scripted answer handles the single call. The second answers both batch items.

```js
import { createLimiter, systemClock, systemRandom } from "@keel-kit/base";
import { ok } from "@keel-kit/result";
import { createCaller, inert } from "@keel-kit/structured-call";
import { scriptedCompleter } from "@keel-kit/structured-call/testing/completer";
import { z } from "zod";

const model = "fixture";
const completer = scriptedCompleter([
  ok({ model, output: { count: 2 } }),
  ok({ model, output: { a: { count: 1 }, b: { count: 2 } } }),
]);
const caller = createCaller({
  completer, models: [model], clock: systemClock, random: systemRandom,
  limiter: createLimiter({ concurrency: 2, maxQueue: 8 }),
  retry: { baseMs: 100, maxMs: 1000, jitter: "full", maxAttempts: 3, invalidOutputRetries: 1 },
});
const request = {
  model, system: "Count the words in each text.", schema: z.strictObject({ count: z.int().nonnegative() }),
  timeoutMs: 5000, maxOutputTokens: 128,
};
const single = await caller.call({ ...request, input: inert("text", "one two") });
if (single.ok) console.log(single.value.value.count);
const batch = await caller.batch([{ id: "a", input: "one" }, { id: "b", input: "one two" }], request);
console.log(batch.prompts, batch.results);
```

Use a schema that Zod can express as JSON Schema. `repairStringified` unwraps stringified objects and arrays where the schema expects containers. Text fields keep their original content. Validation runs after repair. `inert(tag, text)` escapes markup in untrusted data. Keep instructions in `system` and supply text or inline image parts in `input`.

A batch needs distinct IDs. Its answer is an object keyed by ID. Successful items stay in `results` and only unresolved IDs appear in later prompts. The same deadline, attempt cap and invalid-output allowance cover the entire batch. An empty batch sends no prompts. Attempts and prompts count actual calls to the completer, including failed attempts. The caller sums reported usage across attempts and keeps the latest reported context size.

## Seams

Use `messagesCompleter({ client, toolName: "answer" })` from `./messages` with an injected `MessagesClient`. It forces one named tool, passes the token limit to the client and rejects missing, wrong or multiple tool calls. Non-object schemas travel inside a single `value` property. A token limit stop returns `truncated` even if a tool call arrived.

Use `agentCompleter({ runner })` from `./agent` with a `TurnRunner`. It asks for JSON, folds only the completed turn's top-level answer text and requires a reported model. The token limit is a prompt instruction on this path. The backend contract has no output-token setting.

```js
import { agentCompleter, isolatedRunner } from "@keel-kit/structured-call/agent";

export function forBackend(backend, scratch, clock, ids) {
  const runner = isolatedRunner({ backend, scratch, clock, ids, stopGraceMs: 1000 });
  return agentCompleter({ runner });
}
```

Supply a new empty working directory and an environment that points at a fresh configuration directory with API-key credentials for each attempt. The `scratch()` result provides `cwd`, `env` and an async `remove()` that removes both directories. The runner checks `isolatedSpec` with `checkSpec` before start. It permits no tools, settings sources, plugins or tool servers, restricts writes to the working directory, sets an explicit environment and system prompt appendix, and requires a single-turn limit. It never requests a saved handle or resumes a session. An abort interrupts the turn. Cleanup stops the session and removes scratch even on failure. No currently shipped backend advertises all seven isolation fields and the turn limit. An unproven spec returns `unavailable`. Use the Messages adapter for a direct client.

## Testing

`./testing/completer` supplies `scriptedCompleter`. Pass one result or async completion function per attempt and inspect `requests` and `signals`. Use `scriptedTurnRunner` from `./testing/turn-runner` to replay event lists. Set `untilAbort` on an open turn to observe interruption.

`./testing` exports `completerContract`, `turnRunnerContract` and their `describeCompleterConformance` and `describeTurnRunnerConformance` bindings. Pass a fresh scenario factory and a contract-kit test API. The completer's success fixture reports model `reported`, output `{ count: 1 }` and two output tokens. The other cases cover authentication and a pre-aborted signal. The runner factory supplies a runner and an `advance()` function to drain pending work. Supply a completed turn, an overload failure or a turn that stays open until interrupted.

## Lessons

The deadline covers queueing, retries and validation. `RETRYABLE` marks rate limits, overload, errors and invalid output. A reported retry delay replaces backoff. Invalid output retries immediately up to `invalidOutputRetries`, within `maxAttempts`. A usage limit pauses the whole caller until `pausedUntil` in epoch milliseconds. Without a reset time the pause lasts for that caller's lifetime. Configure a single retry policy at the caller when individual client requests must count toward the cap.

For metered calls supply `budget` with a budget instance, USD price lookup and estimated character and image factors. Pass an `account` with each request. Missing prices or accounts fail closed. Use a unique `key` per logical call for stable ledger keys across attempts, or omit it to use hold IDs. Each attempt reserves an estimate based on the input, schema and output limit. Settlement uses the reported dollar cost first, then priced token counts. Unknown cost books the reservation. Avoid charging the same work through an additional backend meter.
