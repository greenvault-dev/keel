import { useFormatter, useLabel } from "@keel-kit/copy/react";
import { contentAt, type Report, type TextRange } from "@keel-kit/documents";
import { useRef, useState } from "react";
import { placeLabel } from "./change-list.ts";
import { answerTo, type Claim, questionsOf } from "./claims.ts";
import { word } from "./copy.ts";
import type { OpenReport, ReportAnswer } from "./report.ts";

type Question = ReturnType<typeof questionsOf>[number];
const keyOf = (question: Question) => JSON.stringify(question.flatMap((c) => c.readings));
interface Answered {
  questions: readonly Question[];
  last: Question;
  generation?: number;
  undo?: () => Promise<ReportAnswer>;
}

interface ReviewRow {
  key: string;
  question: Question;
  ranges: TextRange[];
  message: { data: string };
  done: boolean;
  last: boolean;
  confirm: () => Promise<ReportAnswer>;
  undo: (() => Promise<ReportAnswer>) | undefined;
}

/** Keep the answered row in place. A second press there never answers the next question. */
export function useReview(report: OpenReport): {
  rows: (claims: readonly Claim[], version: Report) => ReviewRow[];
  next: () => void;
} {
  const { text } = useLabel();
  const formatter = useFormatter();
  const [record, keep] = useState<Answered>();
  const pending = useRef(false);
  const next = () => keep(undefined);
  const rows = (claims: readonly Claim[], version: Report) => {
    const open = questionsOf(claims);
    const list =
      record && (pending.current || record.generation === report.get().state?.generation)
        ? record
        : undefined;
    const questions = list?.questions ?? open;
    const remaining = new Set(open.map(keyOf));
    const named = (value: string, id?: string) => {
      const label = id && placeLabel(version, id);
      if (!label) return value;
      if (!value) return text(word("emptyValue", { name: text(label) }));
      return "data" in label ? label.data + " " + value : value;
    };
    return questions.map((question) => {
      const key = keyOf(question);
      const done = !remaining.has(key);
      const ranges = question.flatMap((c) => c.ranges);
      const sources = [...new Set(question.flatMap((c) => c.sources))];
      const figures = formatter.list(
        sources.map((id) => named(contentAt(version, id)?.text ?? "", id)),
      );
      const quotes = question.map((c) =>
        text(word("range", { text: named(c.text, c.ranges[0]?.id) })),
      );
      const message = {
        data: [...quotes, ...(figures ? [text(word("checkAgainst", { figures }))] : [])].join("\n"),
      };
      const last = list?.last === question;
      async function confirm(): Promise<ReportAnswer> {
        if (pending.current || done) return { ok: false, reason: word("decided") };
        pending.current = true;
        keep({ questions, last: question });
        try {
          const result = await report.confirm(...answerTo(question));
          const state = report.get().state;
          if (result.ok && state)
            keep({
              questions,
              last: question,
              generation: state.generation,
              ...(result.undo && { undo: result.undo }),
            });
          else next();
          return result;
        } finally {
          pending.current = false;
        }
      }
      return {
        key,
        question,
        ranges,
        message,
        done,
        last,
        confirm,
        undo: last ? list?.undo : undefined,
      };
    });
  };
  return { rows, next };
}
