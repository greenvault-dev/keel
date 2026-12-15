import type { AnswerDecision, Question, QuestionAnswer } from "@keel-kit/agent-contract";
import { invariant } from "@keel-kit/result";
import { z } from "zod";

export const OTHER = -1;
export interface FormState {
  selections: Record<string, number[]>;
  other: Record<string, string>;
  page: number;
}
export const FormStateSchema: z.ZodType<FormState> = z.object({
  selections: z.record(z.string(), z.array(z.int().min(OTHER))),
  other: z.record(z.string(), z.string()),
  page: z.int(),
});
export function newForm(): FormState {
  return { selections: {}, other: {}, page: 0 };
}
export function clampPage(page: number, count: number): number {
  return Math.max(0, Math.min(Math.trunc(page) || 0, count - 1));
}
export function goTo(s: FormState, page: number, count: number): FormState {
  return { ...s, page: clampPage(page, count) };
}

function selected(s: FormState, id: string): number[] {
  return Object.hasOwn(s.selections, id) ? (s.selections[id] ?? []) : [];
}
export function choose(
  s: FormState,
  qs: readonly Question[],
  qid: string,
  option: number,
): FormState {
  const i = qs.findIndex((q) => q.id === qid),
    q = qs[i];
  if (!q || !Number.isInteger(option) || (option === OTHER ? !q.allowOther : !q.options[option]))
    return s;
  const prev = selected(s, qid);
  const next = q.multiSelect
    ? prev.includes(option)
      ? prev.filter((n) => n !== option)
      : [...prev, option]
    : [option];
  return {
    ...s,
    selections: { ...s.selections, [qid]: next },
    page: !q.multiSelect && option !== OTHER ? clampPage(i + 1, qs.length) : s.page,
  };
}
export function setOther(s: FormState, qid: string, text: string): FormState {
  return { ...s, other: { ...s.other, [qid]: text } };
}

function answer(s: FormState, q: Question): QuestionAnswer {
  const labels = new Set<string>();
  let other: string | undefined;
  for (const n of selected(s, q.id)) {
    if (n === OTHER && q.allowOther && Object.hasOwn(s.other, q.id)) other = s.other[q.id]?.trim();
    else if (Number.isInteger(n)) {
      const option = q.options[n];
      if (option) labels.add(option.label);
    }
    if (!q.multiSelect && (other || labels.size)) break;
  }
  return { selected: Array.from(labels), ...(other ? { other } : {}) };
}
export function isAnswered(s: FormState, q: Question): boolean {
  const a = answer(s, q);
  return a.selected.length > 0 || a.other !== undefined;
}
export function canSubmit(s: FormState, qs: readonly Question[]): boolean {
  return (
    qs.length > 0 &&
    qs.every((q) => isAnswered(s, q)) &&
    new Set(qs.map((q) => q.id)).size === qs.length
  );
}
/** Call on a submittable form. A partial draft cannot represent a person's decision. */
export function toDecision(s: FormState, qs: readonly Question[]): AnswerDecision {
  invariant(canSubmit(s, qs), "Cannot submit an incomplete form");
  return { kind: "answer", answers: Object.fromEntries(qs.map((q) => [q.id, answer(s, q)])) };
}
export function fromDecision(qs: readonly Question[], d: AnswerDecision): FormState {
  const s = newForm();
  for (const q of qs) {
    if (!Object.hasOwn(d.answers, q.id)) continue;
    const a = d.answers[q.id];
    if (!a) continue;
    const indexes = a.selected
      .map((label) => q.options.findIndex((o) => o.label === label))
      .filter((i) => i >= 0);
    if (a.other?.trim() && q.allowOther) {
      s.other[q.id] = a.other;
      indexes.push(OTHER);
    }
    s.selections[q.id] = indexes;
  }
  return s;
}
