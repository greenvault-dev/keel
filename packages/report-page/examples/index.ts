import { type ReportOptions, reportFile } from "@keel-kit/report-page";
import { comparison } from "./comparison.ts";
import { PAPER, THEME } from "./look.ts";
import { recurring } from "./recurring.ts";
import { summary } from "./summary.ts";
import { technical } from "./technical.ts";

export const EXAMPLES: Readonly<Record<string, ReportOptions>> = {
  summary,
  comparison,
  technical,
  recurring,
};

/** The finished file of a report, as text to write or send. */
export const exampleFile = (report: ReportOptions): string =>
  reportFile({
    ...report,
    theme: THEME,
    lang: "en",
    paper: PAPER,
    mode: "system",
    modeSwitch: { light: "Light mode", dark: "Dark mode" },
  });
