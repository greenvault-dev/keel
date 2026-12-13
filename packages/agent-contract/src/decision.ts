// checkDecision: whether a decision may close a request; joinAnswer: one answer as text.
import {
  defineFailures,
  err,
  type FailureOf,
  type Failures,
  ok,
  type Result,
} from "@keel-kit/result";
import { assertNever } from "@keel-kit/result/invariant";
import { z } from "zod";
import { type AgentRequest, type Decision, DecisionSchema, type Question } from "./schemas.ts";
import type { Offered } from "./sets.ts";

export const DecisionFailures: Failures<{
  not_offered: {};
  unknown_option: {};
  other_not_allowed: {};
  wrong_kind: {};
}> = defineFailures({
  not_offered: z.object({}),
  unknown_option: z.object({}),
  other_not_allowed: z.object({}),
  wrong_kind: z.object({}),
});
export type DecisionFailure = FailureOf<typeof DecisionFailures>;

/** "an" before a vowel sound, "a" otherwise, for the kinds named in messages. */
function article(word: string): string {
  return /^[aeiou]/.test(word) ? "an" : "a";
}

/** Own words count only when they hold more than white space. */
function ownWords(other: string | undefined): string | undefined {
  const t = other?.trim();
  return t === undefined || t === "" ? undefined : t;
}

function checkAnswer(q: Question, a: { selected: readonly string[]; other?: string } | undefined) {
  if (a === undefined)
    return DecisionFailures.make("unknown_option", `question ${q.id} has no answer`);
  const labels = new Set(q.options.map((o) => o.label));
  for (const label of a.selected)
    if (!labels.has(label))
      return DecisionFailures.make("unknown_option", `question ${q.id} has no option "${label}"`);
  if (new Set(a.selected).size !== a.selected.length)
    return DecisionFailures.make("unknown_option", `question ${q.id} repeats an option`);
  const other = ownWords(a.other);
  if (other !== undefined && !q.allowOther)
    return DecisionFailures.make("other_not_allowed", `question ${q.id} takes no own words`);
  const chosen = a.selected.length + (other === undefined ? 0 : 1);
  if (chosen === 0)
    return DecisionFailures.make("unknown_option", `question ${q.id} is unanswered`);
  if (!q.multiSelect && chosen > 1)
    return DecisionFailures.make("unknown_option", `question ${q.id} takes one answer`);
  return undefined;
}

function needs(req: AgentRequest, entry: Offered): DecisionFailure | undefined {
  return req.offered.includes(entry)
    ? undefined
    : DecisionFailures.make("not_offered", `request ${req.requestKey} does not offer ${entry}`);
}

/**
 * Whether `d` may close `req`. allow needs `allow_once` or `allow_session` offered for its scope and a
 * permission request; deny and cancel need their own entry offered. answer needs a question request and
 * answers every question id and no other: labels must be the question's options, own words need
 * allowOther, and a single-select question takes exactly one label or own words. submit needs a form
 * request; its content is checked against the form schema by the form's owner, not here. A value that is
 * not a Decision at all is wrong_kind. Returns the parsed decision.
 */
export function checkDecision(req: AgentRequest, d: Decision): Result<Decision, DecisionFailure> {
  const parsed = DecisionSchema.safeParse(d);
  if (!parsed.success) return err(DecisionFailures.make("wrong_kind", "not a decision"));
  const decision = parsed.data;
  const wrong = (): DecisionFailure =>
    DecisionFailures.make(
      "wrong_kind",
      `${article(decision.kind)} ${decision.kind} decision cannot close a ${req.kind} request`,
    );
  switch (decision.kind) {
    case "allow": {
      if (req.kind !== "permission") return err(wrong());
      const f = needs(req, decision.scope === "once" ? "allow_once" : "allow_session");
      return f === undefined ? ok(decision) : err(f);
    }
    case "deny":
    case "cancel": {
      const f = needs(req, decision.kind);
      return f === undefined ? ok(decision) : err(f);
    }
    case "answer": {
      if (req.kind !== "question") return err(wrong());
      const questions = req.questions ?? [];
      const ids = new Set(questions.map((q) => q.id));
      // A malformed request validates nothing: no questions, or two that share an id.
      if (questions.length === 0)
        return err(DecisionFailures.make("unknown_option", "the request carries no questions"));
      if (ids.size !== questions.length)
        return err(DecisionFailures.make("unknown_option", "the request's question ids repeat"));
      for (const key of Object.keys(decision.answers))
        if (!ids.has(key))
          return err(DecisionFailures.make("unknown_option", `no question has the id ${key}`));
      for (const q of questions) {
        const f = checkAnswer(
          q,
          Object.hasOwn(decision.answers, q.id) ? decision.answers[q.id] : undefined,
        );
        if (f !== undefined) return err(f);
      }
      return ok(decision);
    }
    case "submit":
      return req.kind === "form" ? ok(decision) : err(wrong());
    default:
      return assertNever(decision);
  }
}

/** One answer as text: the chosen labels, then the own words, joined by ", ": "A, B, own words". */
export function joinAnswer(selected: readonly string[], other?: string): string {
  const words = ownWords(other);
  return (words === undefined ? selected : [...selected, words]).join(", ");
}
