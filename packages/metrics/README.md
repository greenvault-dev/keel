# @keel-kit/metrics

## Purpose

One way to count, so that every project measures the same thing. It tells how often something happens and how sure that
is, whether a change is real, and what to expect next. For recorded conversations it measures silences, waits for a
reply, steps and endings, from who was heard when. It holds no spoken words.

Everything is closed form: the same input gives the same result. It is not for server telemetry such as request rates or
memory use.

## Install

```sh
pnpm add @keel-kit/metrics @keel-kit/result
pnpm add zod     # only if you use ./schema
```

Pin exact versions in applications. Node 22.18 or newer.

| Entry | Platform | Imports |
|---|---|---|
| `@keel-kit/metrics` | neutral | `@keel-kit/result/invariant` |
| `@keel-kit/metrics/conversation` | neutral | `@keel-kit/result/invariant` |
| `@keel-kit/metrics/schema` | neutral | `zod` (optional peer) |

## API

### Rates

```ts
interface Rate { readonly k: number; readonly n: number; readonly base?: string }   // whole numbers, 0 <= k <= n
function share(rate: Rate): number | undefined;                                     // undefined when n is 0
function rateInterval(rate: Rate): Interval | undefined;                            // Wilson, 95 %: { low, high }
function rateDifference(now: Rate, before: Rate): Difference | undefined;           // Newcombe, 95 %: { by, low, high }
function fisherExact(a: Rate, b: Rate): number;                                     // two-sided p
function holm(ps: readonly number[]): readonly number[];                            // corrected, in the order given

function compareRates(pairs: readonly { now: Rate; before: Rate }[]): readonly Comparison[];
function rateTable(rows: readonly (readonly Rate[])[], against?: number): readonly (readonly RateCell[])[];
interface Comparison { now: Rate; before: Rate; difference?: Difference; p?: number; comparisons: number; distinguishable?: boolean }
interface RateCell { rate: Rate; share?: number; interval?: Interval; comparison?: Comparison }

function expectedCount(history: readonly Rate[], n: number): Result<ExpectedRange, NotEnoughHistory>;
function expectedValue(history: readonly number[]): Result<ExpectedSpread, NotEnoughHistory>;

function percentile(values: readonly number[], p: number): number | undefined;
function spread(values: readonly number[]): Spread | undefined;                     // { n, median, p90, max }
function shareWithin(values: readonly number[], limit: number, base?: string): Rate;
```

```ts
import { compareRates, expectedCount, rateInterval } from "@keel-kit/metrics";

rateInterval({ k: 5, n: 10 });                     // { low: 0.237, high: 0.763 }

const [change] = compareRates([{ now: { k: 56, n: 70 }, before: { k: 48, n: 80 } }]);
change?.difference;                                // { by: 0.2, low: 0.052, high: 0.334 }
change?.distinguishable;                           // true

const weeks = [20, 22, 19, 21, 20, 18, 21, 19].map((k) => ({ k, n: 100 }));
const next = expectedCount(weeks, 100);
if (next.ok) console.log(next.value.low, next.value.high);   // 12 29
```

- **One answer.** `distinguishable` is the answer to "is this change real": Fisher's exact test at 5 %, with Holm's
  correction over all comparisons of the call. Pass everything a reader sees together in one call. An empty base gives
  `undefined`, which means "nobody can say".
- **Compare conversations, not replies.** The test and the intervals take every case as independent. Replies within one
  conversation resemble each other, and counted one by one they make chance look like a change far too often.
- **"No" does not mean unchanged.** The interval shows how large a change could still be. It is for one comparison alone
  and Fisher's test is more cautious, so it can lie clear of zero beside a "no". `comparisons` says how many the correction covers.
- **Expected range.** `expectedCount` judges a new period by at least 8 earlier ones, and is wider when those varied more
  than chance explains. A new period falls outside by chance in about 1 of 20 cases. `low` of 1 or more means that none at
  all would be unusual. Pass comparable periods of one project only.
- `expectedValue` does the same for one value per period, such as a median wait. It is the range of the earlier values,
  and `outsideByChance` says how often a new one leaves it without a cause: 2 in 9 with 8 periods.

### Conversations

```ts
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

type Measured<T> = Result<T, Unmeasured>;      // why not: one of UNMEASURED, such as "incomplete_speech"
function silences(c: Conversation, o: { atLeast: number; until?: readonly string[] }): Measured<readonly Silence[]>;
function listened(c: Conversation, until?: readonly string[]): Measured<number>;
function waits(c: Conversation, o: { after: string; by: string; until?: readonly string[] }): Measured<Waits>;
function openAfter(c: Conversation, kind: string): Measured<number | undefined>;
function stepOutcomes(c: Conversation, name?: string): Measured<Readonly<Record<StepOutcome, number>>>;
function spoke(c: Conversation, speaker: string): Measured<boolean>;
function reviewable(c: Conversation, o: { speaker: string; atLeast: number }): Measured<boolean>;
function collect<T>(all: Iterable<Conversation>, measure: (c: Conversation) => Measured<T>): Collected<T>;
function rateOf(all: Iterable<Conversation>, o: { base: string; among?; test }): { rate: Rate; leftOut: LeftOut };
function speechFromStates(states: readonly SpeakingState[], o: { speakers: readonly string[]; seconds?: number }): Speech;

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
  than a minute is refused: such times are usually milliseconds. A conversation given entirely in milliseconds passes, as
  it looks like a very long one.
- **A speaker without a track never spoke.** A misspelled role therefore looks like a silent one; take roles from constants.
- The schema refuses `undefined` as a value. Write `...(steps && { steps })` when a field may be missing.

### Measuring

```ts
import { shareWithin, spread } from "@keel-kit/metrics";
import { collect, type Conversation, rateOf, silences, spoke, waits } from "@keel-kit/metrics/conversation";

declare const conversations: readonly Conversation[];

const replies = collect(conversations, (c) => waits(c, { after: "caller", by: "assistant", until: ["handover"] }));
const seconds = replies.values.flatMap(({ value }) => value.waits.map((w) => w.seconds));
spread(seconds);                                   // { n, median, p90, max }
shareWithin(seconds, 2, "replies");                // { k, n, base: "replies" }, to describe, not to compare
replies.leftOut;                                   // { incomplete_speech: 3 }

const answered = replies.values.filter(({ value }) => value.waits.length > 0);
const prompt = answered.filter(({ value }) => value.waits.every((w) => w.seconds <= 2));
const rate = { k: prompt.length, n: answered.length, base: "conversations with a reply" };   // to compare

const quiet = rateOf(conversations, {
  base: "conversations in which the caller spoke",
  among: (c) => spoke(c, "caller"),
  test: (c) => {
    const found = silences(c, { atLeast: 5, until: ["handover"] });
    return found.ok ? { ok: true, value: found.value.length > 0 } : found;
  },
});
```

- **A reason instead of a number.** Silences and waits need complete speech from a recording or a log, because a missing
  utterance looks like a silence. Otherwise the result is not `ok` and names the reason. `collect` and `rateOf` count the
  conversations left out by reason. Show that beside the number.
- **Silences** run from the start to the end: also before the first word, after the last one and when one side never
  spoke. `after` and `before` say who spoke around them.
- **Waits** are the gaps between the end of one speaker's turn and the other's reply. Waiting for the other side and
  pausing oneself are different things, so name both roles. `withStep` tells replies that needed a step from the others;
  report them separately. `unanswered` is a last turn that nobody replied to.
- **`until`** names kinds of marks at which listening stops. Waiting for a person after a handover is not a silence. It
  needs to know the marks: pass `marks: []` when there were none, or the reason is `no_marks`. `listened` gives the second
  up to which a gap is a silence.
- **A base in words.** Many conversations end before the other person speaks. `among` takes such cases out, and `base`
  names what is left. `reviewable` also asks for a minimum length.
- **`speechFromStates`** turns a log of who started and stopped speaking into spans. Recordings are not needed.

## Seams

None. The package reads no clock, no storage and no network. Data comes in as arguments.

## Testing

`test/rates.contract.test.ts` compares intervals, tests and corrections with values from statsmodels and scipy.
`test/conversation.contract.test.ts` measures synthetic conversations with known answers, with overlaps, handovers and
missing speech. `test/schema.contract.test.ts` checks that an absent field and an empty list stay apart, and that text, guessed
spans, doubled speakers and impossible counts are refused.

## Lessons

- Twenty unchanged rates compared one by one show one false change on average. Correct over everything shown together.
- Two platforms detect speech differently. Compare their waits only after measuring both on the same recordings.
- A mean hides the long waits that people remember. Report the spread and the share within a limit.
- A missing utterance looks exactly like a silence. Whether the speech is complete is therefore part of the data.
- A lookup that answers "nothing available" and one that breaks often carry the same success code. Counting them
  together hides faults.
- Measurements that hold no text survive when a project deletes personal content.
