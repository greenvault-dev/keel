import type { ScriptedStep } from "@keel-kit/agent-contract/testing/messages-client";
import { type AudienceSlide, AudienceSlideSchema, slideFieldId } from "@keel-kit/documents";
import { suggestSlide } from "./presentation.ts";
import { languageOf } from "./request.ts";
import { voices } from "./sentences.ts";
import type { Open } from "./talk.ts";
import { OutcomeSchema, slideTools } from "./tools.ts";

const assignment =
  /^(set|change|edit|suggest|setze?|ändere?|vorschlag für)\s+(?:the |this slide’s |this slide's |den )?(title|headline|body|takeaway|titel|text)(?:\s+(?:to|auf)\s+|\s*:\s*)(.+)$/iu;

function rewrite(slide: AudienceSlide, text: string) {
  const match = assignment.exec(text);
  if (match?.[1] && match[2] && match[3]) {
    const field = /^(?:title|headline|titel)$/i.test(match[2]) ? "title" : "body";
    const value = match[3].trim().replace(/^[“„"](.+)[”"“]$/, "$1");
    return {
      suggest: /^(?:suggest|vorschlag)/i.test(match[1]),
      next: { ...slide, [field]: value },
    };
  }
  if (
    /^(?:suggest|make|lead|open|schlage?|mach|beginne?)\b/i.test(text) &&
    !/\b(?:notes?|notizen)\b/i.test(text)
  ) {
    const style = /\b(?:question|frage)\b/i.test(text)
      ? "question"
      : /\b(?:number|numbers|figure|zahl|zahlen)\b/i.test(text)
        ? "number"
        : undefined;
    if (style) return { suggest: true, next: suggestSlide(slide, style) };
  }
  return undefined;
}

export function slideStep({ calls, text }: Open): ScriptedStep {
  const { t } = voices[languageOf(text) ?? "en"];
  const [read, done] = calls.flatMap(({ result }) => result ?? []);
  if (!read) return { call: { tool: slideTools.read, input: {} } };
  if (read.failed) return { say: t("slideHelp") };
  if (done) {
    if (done.failed) return { say: t("slideKept") };
    const { applied, suggested } = OutcomeSchema.parse(JSON.parse(done.text));
    return {
      say: t(applied.length ? "slideChanged" : suggested.length ? "slideOffered" : "slideKept"),
    };
  }
  const slide = AudienceSlideSchema.parse(JSON.parse(read.text));
  const result = rewrite(slide, text.trim());
  if (!result) return { say: t("slideHelp") };
  const fields = ["title", "body"] as const;
  const edits = fields.flatMap((field) => {
    const before = slide[field];
    const after = result.next[field];
    return before !== after ? [{ place: slideFieldId(slide.id, field), before, after }] : [];
  });
  if (!edits.length) return { say: t("slideKept") };
  const tool = result.suggest ? slideTools.suggest : slideTools.edit;
  return { call: { tool, input: { changes: [{ title: slide.title || slide.id, edits }] } } };
}
