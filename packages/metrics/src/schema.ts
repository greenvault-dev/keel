// ./schema: validation where rates and conversations enter a program. The only entry that imports zod.
// Every object is strict, so a transcript or a name that an adapter passes along is refused.
import { z } from "zod";
import { type Conversation, STEP_OUTCOMES, TIME_SOURCES } from "./conversation.ts";
import type { Rate } from "./index.ts";

/** How far a time may lie behind the length: clocks of two sources disagree by seconds, not by minutes. */
const SLACK = 60;

const name = z.string().regex(/\S/, { error: "must not be blank" });
const count = z.int().min(0);
const time = z.number().min(0);
const source = z.enum(TIME_SOURCES).exactOptional();

export const RateSchema: z.ZodType<Rate> = z
  .strictObject({ k: count, n: count, base: name.exactOptional() })
  .refine(({ k, n }) => k <= n, { path: ["k"], error: "k must not be larger than n" });

const SpanSchema = z
  .strictObject({ from: time, to: time })
  .refine(({ from, to }) => from < to, { path: ["to"], error: "to must be later than from" });

const SpeechSchema = z.strictObject({
  source: z.enum(TIME_SOURCES),
  complete: z.boolean(),
  tracks: z
    .array(z.strictObject({ speaker: name, spans: z.array(SpanSchema) }))
    .refine((tracks) => new Set(tracks.map((t) => t.speaker)).size === tracks.length, {
      error: "each speaker has one track",
    }),
});

const times = (c: Conversation): number[] => [
  ...(c.speech?.tracks.flatMap((t) => t.spans.map((s) => s.to)) ?? []),
  ...[...(c.steps ?? []), ...(c.marks ?? []), c.ending].map((x) => x?.at ?? 0),
];

export const ConversationSchema: z.ZodType<Conversation> = z
  .strictObject({
    id: name,
    startedAt: z.iso
      .datetime({ offset: true, error: "must be a date and time with a time zone" })
      .exactOptional(),
    seconds: time.exactOptional(),
    speech: SpeechSchema.exactOptional(),
    steps: z
      .array(
        z.strictObject({
          name,
          at: time.exactOptional(),
          seconds: time.exactOptional(),
          outcome: z.enum(STEP_OUTCOMES),
          source,
        }),
      )
      .exactOptional(),
    marks: z
      .array(z.strictObject({ kind: name, at: time.exactOptional(), source }))
      .exactOptional(),
    ending: z.strictObject({ kind: name, at: time.exactOptional() }).exactOptional(),
  })
  .refine((c) => c.seconds === undefined || times(c).every((t) => t <= (c.seconds ?? 0) + SLACK), {
    error: "a time lies more than a minute after the end; all times are seconds, not milliseconds",
  });
