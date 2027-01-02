# @keel-kit/metrics

## Purpose

One form for counts and for recorded conversations, so that every project measures the same thing. A rate is `k`
of `n` with its base in words. A conversation is reduced to times and kinds: who was heard when, which steps ran and
how they ended, what was marked and how it finished. It holds no spoken words.

This version has the shapes and their validation. Intervals, comparisons, silences and waits build on them and are
described in the [design](../../docs/design/ai-and-automation.md#metrics).

It is not for server telemetry such as request rates or memory use.

## Install

```sh
pnpm add @keel-kit/metrics
pnpm add zod     # only if you use ./schema
```

Pin exact versions in applications. Node 22.18 or newer.

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/metrics` | neutral | nothing |
| `@keel-kit/metrics/conversation` | neutral | nothing |
| `@keel-kit/metrics/schema` | neutral | `zod` (optional peer) |

## API

```ts
// @keel-kit/metrics
interface Rate { readonly k: number; readonly n: number; readonly base?: string }   // whole numbers, 0 <= k <= n

// @keel-kit/metrics/conversation
const TIME_SOURCES: readonly ["recording", "log", "transcript"];        // TimeSource
const STEP_OUTCOMES: readonly ["ok", "refused", "failed", "unknown"];   // StepOutcome
interface Span { from: number; to: number }                             // seconds from the start, from < to
interface SpeechTrack { speaker: string; spans: readonly Span[] }
interface Speech { source: TimeSource; complete: boolean; tracks: readonly SpeechTrack[] }   // one track per speaker
interface Step { name: string; at?: number; seconds?: number; outcome: StepOutcome; source?: TimeSource }
interface Mark { kind: string; at?: number; source?: TimeSource }
interface Ending { kind: string; at?: number }
interface Conversation {
  id: string;
  startedAt?: string;            // ISO 8601 with a time zone
  seconds?: number;
  speech?: Speech;
  steps?: readonly Step[];
  marks?: readonly Mark[];
  ending?: Ending;
}

// @keel-kit/metrics/schema
const RateSchema: z.ZodType<Rate>;
const ConversationSchema: z.ZodType<Conversation>;
```

Every project writes one adapter from its own platform to `Conversation` and validates what comes out:

```ts
import type { Conversation } from "@keel-kit/metrics/conversation";
import { ConversationSchema } from "@keel-kit/metrics/schema";

const conversation: Conversation = ConversationSchema.parse({
  id: "example-1",
  seconds: 31,
  speech: {
    source: "log",
    complete: true,
    tracks: [
      { speaker: "assistant", spans: [{ from: 0, to: 4 }, { from: 9, to: 14 }] },
      { speaker: "caller", spans: [{ from: 5, to: 8 }] },
    ],
  },
  steps: [{ name: "look up an entry", at: 14, seconds: 3, outcome: "refused" }],
  marks: [{ kind: "goodbye", at: 27 }],
  ending: { kind: "hung up" },
});
console.log(conversation.steps?.length);   // 1
```

- **Absent means not known, an empty list means none.** Leave `steps` out when the platform does not report them;
  pass `[]` when it reports that none ran. Never fill in a zero.
- **Never guess an end.** When only the start of a turn is known, leave the turn out of the spans and set
  `complete: false`. The schema refuses a span without length.
- **`refused` is a normal negative answer**, such as "nothing available". `failed` is a fault. Platforms often
  report both as success, so decide from the content of the result.
- **A step without a time still counts.** A mark or an ending may lack one too.
- **Each time can name its source.** Speech may come from a recording while steps come from a log.
- **Kinds and speakers are the project's own words.** Use roles such as `caller`, not names of people.
- The schemas are strict. A transcript or a name that an adapter passes along is refused, not carried.
- All times are seconds. A time slightly after `seconds` is accepted, because clocks of different sources disagree. More
  than a minute is refused: such times are usually milliseconds.
- The schema refuses `undefined` as a value. Write `...(steps && { steps })` when a field may be missing.

## Seams

None. The package reads no clock, no storage and no network. Data comes in as arguments.

## Testing

`test/schema.contract.test.ts` checks that an absent field and an empty list stay apart, and that text, guessed
spans, doubled speakers and impossible counts are refused.

## Lessons

- A missing utterance looks exactly like a silence. Whether the speech is complete is therefore part of the data.
- A lookup that answers "nothing available" and one that breaks often carry the same success code. Counting them
  together hides faults.
- Measurements that hold no text survive when a project deletes personal content.
