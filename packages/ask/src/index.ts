import {
  type AgentRequest,
  type AnswerDecision,
  type AskLimits,
  joinAnswer,
  type Question,
  type QuestionOption,
} from "@keel-kit/agent-contract";
import type { Json } from "@keel-kit/base";
import { isStorableText } from "@keel-kit/event-log";
import {
  assertNever,
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  ok,
  type Result,
} from "@keel-kit/result";
import { z } from "zod";

interface AtQuestion {
  question: number;
}
interface AtOption extends AtQuestion {
  option: number;
}
interface Bounds {
  got: number;
  max: number;
}
const index = z.int().nonnegative();
const atQuestion = z.object({ question: index });
const atOption = atQuestion.extend({ option: index });
const bounds = z.object({ got: index, max: index });
export const AskFailures: Failures<{
  not_an_object: {};
  no_questions: {};
  too_many_questions: Bounds;
  blank_question: AtQuestion;
  duplicate_question: AtQuestion;
  too_few_options: AtQuestion;
  too_many_options: AtQuestion & Bounds;
  blank_label: AtOption;
  duplicate_label: AtOption;
  too_long: AtQuestion & { option?: number; max: number };
}> = defineFailures({
  not_an_object: z.object({}),
  no_questions: z.object({}),
  too_many_questions: bounds,
  blank_question: atQuestion,
  duplicate_question: atQuestion,
  too_few_options: atQuestion,
  too_many_options: atQuestion.extend(bounds.shape),
  blank_label: atOption,
  duplicate_label: atOption,
  too_long: atQuestion.extend({ option: index.exactOptional(), max: index }),
});
export type AskFailure = FailureOf<typeof AskFailures>;
export type RefusalTexts = {
  readonly [K in AskFailure["kind"]]: (f: Extract<AskFailure, { kind: K }>) => string;
};

export function refusalMessage(f: AskFailure, texts: RefusalTexts): string {
  switch (f.kind) {
    case "not_an_object":
      return texts.not_an_object(f);
    case "no_questions":
      return texts.no_questions(f);
    case "too_many_questions":
      return texts.too_many_questions(f);
    case "blank_question":
      return texts.blank_question(f);
    case "duplicate_question":
      return texts.duplicate_question(f);
    case "too_few_options":
      return texts.too_few_options(f);
    case "too_many_options":
      return texts.too_many_options(f);
    case "blank_label":
      return texts.blank_label(f);
    case "duplicate_label":
      return texts.duplicate_label(f);
    case "too_long":
      return texts.too_long(f);
    default:
      return assertNever(f);
  }
}
const text = (maxLength: number) => ({ type: "string", maxLength });
export function askInputJsonSchema(limits: AskLimits): Json {
  return {
    type: "object",
    required: ["questions"],
    properties: {
      questions: {
        type: "array",
        minItems: 1,
        maxItems: limits.questions,
        items: {
          type: "object",
          required: ["question", "options"],
          properties: {
            question: { ...text(limits.question), pattern: "\\S" },
            header: text(limits.header),
            multiSelect: { type: "boolean" },
            options: {
              type: "array",
              minItems: limits.optionsMin,
              maxItems: limits.optionsMax,
              items: {
                type: "object",
                required: ["label"],
                properties: {
                  label: { ...text(limits.label), pattern: "\\S" },
                  description: { type: "string" },
                  preview: text(limits.preview),
                },
              },
            },
          },
        },
      },
    },
  };
}

function record(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
const optionalText = (v: unknown): v is string | undefined =>
  v === undefined || (typeof v === "string" && isStorableText(v));
const tooLong = (s: string | undefined, max: number) =>
  s !== undefined && s.length > max && Array.from(s).length > max;
const malformed = () =>
  err(AskFailures.make("not_an_object", "Expected an ask input object with typed fields"));

function parseOptions(
  raw: unknown,
  question: number,
  l: AskLimits,
): Result<QuestionOption[], AskFailure> {
  if (!Array.isArray(raw) || raw.length < l.optionsMin)
    return err(AskFailures.make("too_few_options", "Too few options", { question }));
  if (raw.length > l.optionsMax)
    return err(
      AskFailures.make("too_many_options", "Too many options", {
        question,
        got: raw.length,
        max: l.optionsMax,
      }),
    );
  const options: QuestionOption[] = [];
  const seen = new Set<string>();
  for (const [option, v] of (raw as unknown[]).entries()) {
    if (!record(v)) return malformed();
    const { label, description, preview } = v;
    if (typeof label !== "string" || !label.trim())
      return err(AskFailures.make("blank_label", "Missing label", { question, option }));
    if (tooLong(label, l.label))
      return err(
        AskFailures.make("too_long", "Label too long", { question, option, max: l.label }),
      );
    if (seen.has(label.trim()))
      return err(AskFailures.make("duplicate_label", "Repeated label", { question, option }));
    if (!isStorableText(label) || !optionalText(description) || !optionalText(preview))
      return malformed();
    if (tooLong(preview, l.preview))
      return err(
        AskFailures.make("too_long", "Preview too long", { question, option, max: l.preview }),
      );
    seen.add(label.trim());
    options.push({
      label: label.trim(),
      ...(description === undefined ? {} : { description }),
      ...(preview === undefined ? {} : { preview }),
    });
  }
  return ok(options);
}

export function parseAsk(input: unknown, l: AskLimits): Result<Question[], AskFailure> {
  if (!record(input)) return malformed();
  const raw = input["questions"];
  if (!Array.isArray(raw) || !raw.length)
    return err(AskFailures.make("no_questions", "Expected at least one question"));
  if (raw.length > l.questions)
    return err(
      AskFailures.make("too_many_questions", "Too many questions", {
        got: raw.length,
        max: l.questions,
      }),
    );
  const qs: Question[] = [];
  const seen = new Set<string>();
  for (const [question, v] of (raw as unknown[]).entries()) {
    if (!record(v)) return malformed();
    const { question: prompt, header, multiSelect = false, options } = v;
    if (typeof prompt !== "string" || !prompt.trim())
      return err(AskFailures.make("blank_question", "Missing question", { question }));
    if (tooLong(prompt, l.question))
      return err(AskFailures.make("too_long", "Question too long", { question, max: l.question }));
    if (seen.has(prompt.trim()))
      return err(AskFailures.make("duplicate_question", "Repeated question", { question }));
    if (!isStorableText(prompt) || !optionalText(header) || typeof multiSelect !== "boolean")
      return malformed();
    if (tooLong(header, l.header))
      return err(AskFailures.make("too_long", "Header too long", { question, max: l.header }));
    const parsed = parseOptions(options, question, l);
    if (!parsed.ok) return parsed;
    seen.add(prompt.trim());
    qs.push({
      id: String(question),
      prompt: prompt.trim(),
      ...(header === undefined ? {} : { header }),
      multiSelect,
      allowOther: true,
      options: parsed.value,
    });
  }
  return ok(qs);
}

export function askRequest(
  requestKey: string,
  qs: readonly Question[],
  o: { allowOther: boolean; itemId?: string; title?: string },
): AgentRequest {
  const { allowOther, ...fields } = o;
  return {
    kind: "question",
    requestKey,
    ...fields,
    risk: "decision",
    offered: ["cancel"],
    questions: qs.map((q) => ({ ...q, allowOther: q.allowOther && allowOther })),
  };
}

export function answerForModel(qs: readonly Question[], d: AnswerDecision): Json {
  const prompts = new Set<string>(),
    repeated = new Set<string>();
  for (const q of qs) {
    if (prompts.has(q.prompt)) repeated.add(q.prompt);
    prompts.add(q.prompt);
  }
  const entries = qs.map(({ id, prompt }, i) => {
    let key = prompt;
    if (repeated.has(prompt)) {
      do {
        key = "#" + (i + 1) + " " + key;
      } while (prompts.has(key));
    }
    const a = d.answers[id];
    return [key, joinAnswer(a?.selected ?? [], a?.other)] as const;
  });
  return Object.fromEntries(entries);
}
export function closedForModel(how: "cancelled" | "expired"): Json {
  return { closed: how };
}
