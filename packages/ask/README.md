# @keel-kit/ask

## Purpose

Validate questions, edit serialisable answer drafts and carry a question across process restarts. All entry points are neutral. Apps supply the bounds and refusal language.

## Install

After publication, install with the peers below. Use Node 22.18 or newer on Node. Only the testing entry needs contract-kit.

```sh
pnpm add @keel-kit/ask @keel-kit/agent-contract @keel-kit/base @keel-kit/event-log @keel-kit/log @keel-kit/result zod
pnpm add -D @keel-kit/contract-kit
```

## API

```ts
import { parseAsk, askRequest, refusalMessage, answerForModel } from "@keel-kit/ask";
import { newForm, choose, canSubmit, toDecision } from "@keel-kit/ask/form";

const parsed = parseAsk({
  questions: [{ question: "Theme?", options: [{ label: "Light" }, { label: "Dark" }] }],
}, limits);
if (!parsed.ok) return refusalMessage(parsed.error, texts);
const request = askRequest(requestKey, parsed.value, { allowOther: true });
const questions = request.questions ?? [];
const draft = choose(newForm(), questions, "0", 1);
if (canSubmit(draft, questions)) {
  const decision = toDecision(draft, questions);
  return answerForModel(questions, decision);
}
```

Use `askInputJsonSchema(limits)` as the tool schema. Each question takes `question`, optional `header` and `multiSelect`, and an array of options with a label and optional description and preview. Length bounds count Unicode code points. Prompts and labels are trimmed and must be unique within the ask and question respectively. Parsing returns the first failure with zero-based indexes. Supply one formatter per `AskFailures` kind. Parsed question ids are decimal indexes. The request can restrict own words for all questions. Model answers map prompts to joined text, prefixing repeated prompts with their one-based position. `closedForModel` returns the cancellation or expiry as `{ closed }`.

On the form entry, select `OTHER` and call `setOther` to edit free text. Choosing a single label advances the page. Use `isAnswered` per question and `canSubmit` before calling `toDecision`. An incomplete draft fails the submission invariant. Use `FormStateSchema` to restore data and `goTo` or `clampPage` with the current question count. Replay stored choices with `fromDecision`.

For suspended questions, register `askEventTypes` from `@keel-kit/ask/suspend` in the log. Give `suspendingAskTool` a name, description, limits, texts, note, ids, keyOf and sinkFor. Optional title and allowOther apply to the posted card. The tool returns the note after the write lands and a tool error on failure. The app controls whether to interrupt after posting.

```ts
import { answerSend, askCloser, openAsks } from "@keel-kit/ask/suspend";

const taps = [askCloser({ sinkFor })];
const open = openAsks(rows);
const result = answerSend(open.get(askId), decision, {
  clientId: ids.next(), actor: principal, frame: JSON.stringify,
});
if (result.ok) await manager.dispatch(key, result.value.send);
```

Install the tap on the server when creating the manager. Fold rows from one scope in sequence order. A newer post supersedes the older one. An absent ask returns `unknown_ask`. Invalid answers return `invalid_answer` and leave the question open. The tap closes the ask when the prompt lands. Repeated closes are harmless. The tap checks the metadata shape. The app must authenticate the actor and validate untrusted answers against the open snapshot before dispatch.

## Seams

Use agent-contract's `AskLimits`, `Question` and `AnswerDecision`. The suspend entry takes an IdSource, a function resolving the session key from context, an event-log sink per key and a framing function for the answering send. Each app supplies its own `RefusalTexts`.

## Testing

```ts
import * as ask from "@keel-kit/ask";
import * as form from "@keel-kit/ask/form";
import * as suspend from "@keel-kit/ask/suspend";
import { describeAskConformance } from "@keel-kit/ask/testing";
import { vitestApi } from "@keel-kit/contract-kit/vitest";

describeAskConformance(() => ({ ask, form, suspend }), vitestApi);
```

The shared `askContract` exercises the parser, prompt rendering, form choices, write completion and refolding with a memory log.

## Lessons

Use ids for answers because native prompts can repeat. The log holds the durable question. An accepted send can still be waiting for delivery, so close on the recorded prompt.
