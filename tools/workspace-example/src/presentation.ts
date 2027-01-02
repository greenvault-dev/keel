// The example's English slide script. Figures come from the saved table, never from a later draft.
import type { AudienceSlide, Report, Slide, SlideGraphic, SlideSource } from "@keel-kit/documents";
import { type Facts, formatter, sheetOf, statements, work } from "./figures.ts";

export const discussion: SlideGraphic = { kind: "question", points: [] };
export const slide = (
  id: string,
  title: string,
  body: string,
  notes: string,
  graphic: SlideGraphic,
): Slide => ({ id, title, body, notes, graphic, layout: "split", compact: false });

function ranking(points: SlideGraphic["points"]) {
  const sorted = points.toSorted((a, b) => b.value - a.value);
  const [first, second] = sorted;
  const scores = sorted.map(({ label, value }) => `${label} ${value}`).join(", ") + ".";
  if (!first || !second || first.value === second.value) return { scores };
  return {
    scores,
    leader: first.label,
    runnerUp: second.label,
    most: first.value,
    gap: first.value - second.value,
  };
}

export function briefing(source: SlideSource, report: Report) {
  const sheet = sheetOf(report);
  const facts = sheet && work(sheet);
  if (!facts || "bad" in facts) {
    const words = report.blocks.flatMap((block) =>
      block.kind !== "table" && block.text.trim() ? [block.text] : [],
    );
    return {
      title: source.title,
      slides: [
        slide("overview", words[0] ?? source.title, words.slice(1).join(" "), "", discussion),
      ],
    };
  }
  return shiftBriefing(facts);
}

/** Creation and refresh project the same parts from the same inputs. */
export function shiftBriefing(facts: Facts) {
  const { teams, total, share, reserve, leaders } = facts;
  const slides: Slide[] = [];
  if (teams.size) {
    const points = Array.from(teams, ([label, value]) => ({ label, value }));
    slides.push(
      slide(
        "overview",
        `${total} units in one shift`,
        `The teams used ${share}% of planned capacity.`,
        "Start with the total. Ask what changed since the previous shift.",
        { kind: "columns", points },
      ),
    );
    const { leader, runnerUp, most, gap, scores } = ranking(points);
    slides.push(
      slide(
        "teams",
        `${formatter.list(leaders)} led the shift`,
        leader ? `${leader} made ${most} units, ${gap} more than ${runnerUp}.` : scores,
        leader
          ? `Pause here. Ask the team leads what helped ${leader} this shift.`
          : "Invite each team to comment.",
        { kind: "bars", points },
      ),
    );
  }
  const { usage, recommendation } = statements(facts);
  slides.push(
    slide(
      "reserve",
      reserve > 0 ? `Keep ${reserve} units in reserve` : usage,
      reserve > 0
        ? teams.size
          ? "Leave room for late orders before taking on more work."
          : usage
        : recommendation,
      "Check with dispatch before making a commitment.",
      reserve >= 0
        ? {
            kind: "capacity",
            points: [
              { label: "Used", value: total },
              { label: "Reserve", value: reserve },
            ],
          }
        : discussion,
    ),
  );
  return { title: teams.size ? "Shift briefing" : "Capacity briefing", slides };
}

/** The preview and the chat share these two alternatives. Both receive only the audience view. */
export function suggestSlide(
  { graphic: { kind, points }, title, body }: AudienceSlide,
  style: "number" | "question",
) {
  const question = style === "question";
  const [used, reserve] = points;
  if (kind === "capacity" && used && reserve) {
    const plan = used.value + reserve.value;
    if (plan > 0)
      return question
        ? {
            title: "What can we still take on?",
            body: `${reserve.value} units remain available from the ${plan}-unit plan.`,
          }
        : {
            title: `${reserve.value} units in reserve`,
            body: `Keep ${formatter.count((100 * reserve.value) / plan)}% of the plan available for late orders.`,
          };
  }
  if (kind === "columns") {
    const total = points.reduce((sum, point) => sum + point.value, 0);
    return question
      ? { title: "How much did we produce?", body: `${total} units across ${points.length} teams.` }
      : { title: `${total} units produced`, body: ranking(points).scores };
  }
  if (kind === "bars") {
    const { leader, most, gap, runnerUp, scores } = ranking(points);
    return question
      ? {
          title: "Which team led the shift?",
          body: leader ? `${leader} made ${most} units, ahead of ${runnerUp} by ${gap}.` : scores,
        }
      : { title: leader ? `${leader} led by ${gap} units` : "Team output", body: scores };
  }
  return {
    title: question ? "What should change next?" : "Next steps",
    body: body || title || "Agree on one follow-up.",
  };
}
