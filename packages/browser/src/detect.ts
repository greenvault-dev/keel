export interface PageSnapshot {
  url: string;
  status?: number;
  structure: readonly string[];
  text: string;
}
export type PageState = "ok" | "unavailable" | "gone" | "unknown";
export type Detector = (snapshot: PageSnapshot) => PageState | undefined;
export function classifyPage(
  snapshot: PageSnapshot | undefined,
  detectors: readonly Detector[],
): PageState {
  if (snapshot)
    for (const detector of detectors) {
      const state = detector(snapshot);
      if (state && state !== "unknown") return state;
    }
  return "unknown";
}
