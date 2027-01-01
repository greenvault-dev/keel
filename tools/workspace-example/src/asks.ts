// Which request the message box suggests: one that does something in the report beside it.
import { presentationOf, type Report, workbookTable } from "@keel-kit/documents";
import { counts, sheetOf, unfit, wholeNumber, work } from "./figures.ts";
import type { Request } from "./request.ts";

export type Ask =
  | "ask"
  | "askFigure"
  | "askCheck"
  | "askLeader"
  | "askNote"
  | "askWorkbook"
  | "askSlide";

export function suggestedAsk(report: Report, last: Request | undefined): Ask {
  if (workbookTable(report)) return "askWorkbook";
  if (presentationOf(report)) return "askSlide";
  const sheet = sheetOf(report);
  const facts = sheet && work(sheet);
  if (sheet && facts && !("bad" in facts)) {
    // After a request for one figure the rest can still be corrected. Suggestions wait for the author.
    const done = last?.kind === "correct" && (last.suggest || !last.figures.named.size);
    if (unfit(report).length && !done) return "ask";
    const blue = sheet.rows.find(({ name }) => name === "Blue");
    const named = last?.kind === "correct" ? last.figures.named.get("Blue") : undefined;
    if (blue && wholeNumber(blue.text) === counts.Blue && (named ?? counts.Blue) === counts.Blue)
      return "askFigure";
    const topic = last && "topic" in last ? last.topic : undefined;
    if (topic !== "check") return "askCheck";
    if (facts.leaders.length) return "askLeader";
  }
  return "askNote";
}
