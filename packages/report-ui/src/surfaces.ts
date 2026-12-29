/** The menus of a report, by the names an app's menu policy sees. */
export const REPORT_SURFACES = ["report", "revision", "selection", "comment"] as const;
export type ReportSurface = (typeof REPORT_SURFACES)[number];
