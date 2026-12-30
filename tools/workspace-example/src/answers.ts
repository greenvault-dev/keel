// What the assistant says of a report, and its corrections as changes. Both come from the table and nothing else.
import { contentAt, isBlank, type Report } from "@keel-kit/documents";
import {
  type Correction,
  formatter,
  givenRows,
  inOtherWords,
  type Named,
  type Sheet,
  sentencesOf,
  sheetOf,
  unfit,
  work,
} from "./figures.ts";
import type { Question } from "./request.ts";
import { type Voice, voices } from "./sentences.ts";
import type { Change, Sent } from "./tools.ts";

/** The corrections as changes to undo or decide one by one. The total and the sentences follow from the table. */
export function asChanges(
  corrections: readonly Correction[],
  { t }: Voice,
  report: Report,
): Change[] {
  const figures = t("figures");
  const { rows: [row] = [], total } = sheetOf(report) ?? {};
  const table = report.blocks.find(
    (block) =>
      block.kind === "table" && row && contentAt({ blocks: [block] }, row.place) !== undefined,
  );
  const places = corrections.flatMap(({ about, edits }) => (about === "figures" ? edits : []));
  const given = places.map(({ place }) => place).filter((place) => place !== total?.place);
  return corrections.map(({ about, edits }) => ({
    title: t(about),
    edits,
    ...(table && { restsOn: [table.id, ...(about === "figures" ? given : [])] }),
    ...(about !== "figures" && corrections[0]?.about === "figures" && { needs: figures }),
  }));
}

/** The figures that this report has a row for, by the name the row has. */
export function placed(figures: Named, sheet: Sheet) {
  const rows = givenRows(sheet);
  const found = new Map<string, number>();
  const lost: string[] = [];
  for (const [name, value] of figures) {
    const row = rows.find((r) => r.name.toLowerCase() === name.toLowerCase());
    if (row) found.set(row.name, value);
    else lost.push(name);
  }
  return { found, lost };
}
/** Says who has which revision, and what is not in it. `since` tells of changes that came after it went out. */
export function delivered({ to, revision: n, open }: Sent, voice: Voice, since = false): string {
  const { t, revision, notIncluded } = voice;
  return [
    capital(t(since ? "sentEarlier" : "sent", { to, version: revision(n) })),
    ...(open ? [notIncluded(open)] : []),
    t("example"),
    ...(since ? [t("sendAgain")] : []),
  ].join(" ");
}
/** Sentences of the report as an answer names them. */
const quoted = (sentences: readonly string[], { t }: Voice): string[] =>
  sentences.map((text) => {
    const words = text.replace(/\.$/, "");
    return t("quote", { text: words.length > 80 ? words.slice(0, 79).trimEnd() + "…" : words });
  });
/** A sentence that somebody wrote in other words is not brought in line, so the answer names it. A source note says
 * nothing about the table. */
export function hint(report: Report, voice: Voice): string[] {
  const { t, list } = voice;
  const sources = Object.values(voices).map((v) => v.t("source", { text: "" }));
  const own = inOtherWords(report).filter((text) => !sources.some((s) => text.startsWith(s)));
  return own.length ? [t("yours", { n: own.length, sentences: list(quoted(own, voice)) })] : [];
}
/** What of the total and the sentences these corrections change, in words. */
export function restOf(corrections: readonly Correction[], report: Report, { t }: Voice): string[] {
  const total = sheetOf(report)?.total?.place;
  const places = corrections.flatMap(({ edits }) => edits.map(({ place }) => place));
  const n = corrections.reduce(
    (sum, { about, edits }) => (about === "figures" ? sum : sum + edits.length),
    0,
  );
  return [
    ...(total !== undefined && places.includes(total) ? [t("total")] : []),
    ...(n ? [t("sentences", { n })] : []),
  ];
}
export function outcome(report: Report, { t, list }: Voice): string {
  const sheet = sheetOf(report);
  const now = sheet && work(sheet);
  if (!now || "bad" in now) return "";
  if (unfit(report).length) return t("moved");
  const { leaders, share, plan, reserve } = now;
  const total = formatter.count(now.total);
  const most = formatter.count(now.most);
  const said = sheet.teams
    ? t("teams", { n: leaders.length, total, most, names: list(leaders) })
    : t("output", { total, share });
  return reserve < 0 ? `${said} ${t("over", { over: -reserve, plan })}` : said;
}

function answer(report: Report, request: Extract<Question, { kind: "ask" }>, voice: Voice): string {
  const { t, list } = voice;
  if (isBlank(report)) return t("empty") + " " + t("mayDraft");
  const sheet = sheetOf(report);
  if (!sheet) return t("noTable");
  const facts = work(sheet);
  if ("bad" in facts) return t("unreadable", { text: facts.bad.text, name: facts.bad.name });
  if ("name" in request) {
    const row = givenRows(sheet).find(({ name }) => name === request.name);
    if (row) return t("stands", { name: row.name, value: row.text });
    return t("unknown", {
      name: request.name,
      names: list(givenRows(sheet).map(({ name }) => name)),
    });
  }
  const { leaders, most, total, plan, share, reserve } = facts;
  switch (request.topic) {
    case "leader":
      return leaders.length
        ? t("leader", { n: leaders.length, names: list(leaders), most })
        : t("noTeams");
    case "reserve":
      return reserve > 0 ? t("reserve", { reserve, plan }) : t("noReserve", { total, plan });
    case "check": {
      const rest = unfit(report).flatMap(({ about, edits }) => {
        if (about === "figures") return [t("total")];
        const changed = edits.flatMap(({ before, after }) => {
          const kept = sentencesOf(after);
          return sentencesOf(before).filter((text) => !kept.includes(text));
        });
        return quoted(changed, voice);
      });
      const own = hint(report, voice);
      const said = rest.length
        ? t("differs", { rest: list(rest) })
        : t(own.length ? "fitsPartly" : "fits", { total });
      return [said, ...own].join(" ");
    }
    default:
      return t("sumIs", { total, share, plan });
  }
}

/** The answer to a question. One about the report has none until the report was read. */
export function reply(
  question: Question,
  { sent, report }: { sent: readonly Sent[]; report?: Report | undefined },
  voice: Voice,
): string {
  if (question.kind === "ask") return report ? answer(report, question, voice) : "";
  const { t, list, revision } = voice;
  const got = sent.map((s) => t("got", { to: s.to, version: revision(s.revision) }));
  return got.length ? t("gotAll", { list: list(got) }) : t("gotNone");
}
export const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
