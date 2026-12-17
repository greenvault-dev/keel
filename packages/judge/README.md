# @keel-kit/judge

## Purpose

Score one or more pieces of text against a rubric or classify them under a closed set of rules. The application supplies the instructions, data, threshold policy and fallback label. The package is platform-neutral.

## Install

Install matching exact versions of `@keel-kit/judge`, `@keel-kit/structured-call`, `@keel-kit/model-budget`, `@keel-kit/result` and the structured caller's remaining peers (`@keel-kit/agent-contract`, `@keel-kit/base`, `@keel-kit/event-log`, `@keel-kit/log` and `zod`).

## API

Run this example locally with two scripted replies. It sends no requests to a provider.

```js
import { createLimiter, systemClock, systemRandom } from "@keel-kit/base";
import { classify, evaluateScoreGate, score } from "@keel-kit/judge";
import { ok } from "@keel-kit/result";
import { createCaller } from "@keel-kit/structured-call";
import { scriptedCompleter } from "@keel-kit/structured-call/testing/completer";

const model = "fixture";
const caller = createCaller({
  models: [model], clock: systemClock, random: systemRandom,
  limiter: createLimiter({ concurrency: 1 }),
  retry: { baseMs: 100, maxMs: 500, jitter: "none", maxAttempts: 1, invalidOutputRetries: 0 },
  completer: scriptedCompleter([
    ok({ model, output: { scores: { time: { score: 2, reasoning: "The hour is explicit." } }, narrative: "A clear time." } }),
    ok({ model, output: { label: "review", reason: "The day is missing." } }),
  ]),
});
const request = {
  system: "Review the invitation.", model, timeoutMs: 5000, maxOutputTokens: 200,
  subjects: [{ label: "note", text: "Meet at noon." }],
};
const report = await score(caller, { ...request, rubric: {
  scale: { min: 0, max: 2 }, defaultThreshold: 1,
  criteria: [{ id: "time", question: "Is there a time?", threshold: 2 }],
} });
if (report.ok) console.log(evaluateScoreGate(report.value.scores, { mode: "all", threshold: 1 }));
const decision = await classify(caller, {
  ...request, labels: ["ready", "review"], failClosed: "review", reasonFor: ["review"],
  rules: ["Choose review if the note lacks a day or time."],
});
console.log(decision.label, decision.decided);
```

`scoreSchema(rubric)` requires one bounded numeric score with nonblank reasoning per ID and a narrative. Use distinct, nonblank IDs outside the built-in object property names, nonblank questions, finite increasing scale endpoints and thresholds inside that scale. Invalid rubrics throw when constructing a schema and yield a `refused` result from `score`. Scores follow rubric order. A criterion threshold overrides the default. The report includes attempt count and any cost the caller reports.

`evaluateScoreGate` compares the mean (`avg`) or lowest score (`min`) with an inclusive threshold. The average gate compares decimal scores before rounding the displayed mean. Mode `all` requires the same floor on every score and each criterion's individual pass. Omit the rule for `none`. An active gate fails on empty or nonfinite evidence.

`classify` requires a nonempty label set containing the fallback and every label in `reasonFor`. Choose a fallback that cannot authorize an action. A valid fallback verdict has `decided: true`. A failed call, malformed output, off-list verdict or missing required reason yields `decided: false`, the fallback and a typed failure. Only act on a positive, decided verdict.

## Seams

Both operations pass subjects to the caller as escaped data. Supply trusted instructions separately. Treat model responses as untrusted text. The caller owns model restrictions, cancellation, timeout, retries and accounting. With a budget configured, pass an `account` to both operations. Use a unique `key` per logical call or omit it to use hold IDs. For one attempt set both `maxAttempts: 1` and `invalidOutputRetries: 0`.

## Testing

Use `scriptedCompleter` from `@keel-kit/structured-call/testing/completer` for local model responses. Pair it with `memoryBudgetStore` from `@keel-kit/model-budget/testing/budget-store` to exercise reservations and denial without external calls.

## Lessons

Keep the decision separate from its display. Scores of 0.6 and 0.7 meet an average threshold of 0.65 even when binary arithmetic rounds the mean down. A rounded display can also hide a narrow miss. Use the gate verdict for the decision.

A fallback and a deliberate verdict can share a label. Check `decided` before using a classification and retain the failure for diagnostics.
