// The invented logs of the teams. A task may read them only when its facts say so.
import { z } from "zod";

const LogSchema = z.object({
  team: z.string(),
  entries: z.array(z.object({ until: z.string(), units: z.number() })),
});
export const SourceSchema = z.object({ title: z.string(), logs: z.array(LogSchema) });
export type Source = z.infer<typeof SourceSchema>;

/** The ID that a task names in `reads`. */
export const TEAM_LOGS = "team-logs";
const entries = (...units: number[]) =>
  units.map((n, i) => ({ until: `${String(8 + 2 * i).padStart(2, "0")}:00`, units: n }));
/** Two of the teams counted other figures than the report gives. */
export const sources: Readonly<Record<string, Source>> = {
  [TEAM_LOGS]: {
    title: "Team logs",
    logs: [
      { team: "Red", entries: entries(31, 29, 28, 32) },
      { team: "Blue", entries: entries(40, 38, 41, 36) },
      { team: "Gold", entries: entries(44, 45, 43, 43) },
    ],
  },
};

/** What each team made according to its log. */
export const counted = ({ logs }: Source): Map<string, number> =>
  new Map(logs.map(({ team, entries: all }) => [team, all.reduce((n, { units }) => n + units, 0)]));
