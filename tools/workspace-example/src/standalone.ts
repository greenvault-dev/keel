import type { Slide } from "@keel-kit/documents";
import { discussion, slide } from "./presentation.ts";

/** A discussion outline from a topic alone. The author supplies the facts in chat. */
export function standaloneSlides(topic: string, locale: "en" | "de"): Slide[] {
  const de = locale === "de";
  return [
    slide(
      "topic",
      topic,
      de ? "Welche Entscheidung steht an?" : "What decision do we need to make?",
      "",
      discussion,
    ),
    {
      ...slide(
        "options",
        de ? "Die Optionen" : "Our options",
        de
          ? "Was spricht für und gegen die einzelnen Wege?"
          : "What would we gain or give up with each approach?",
        "",
        discussion,
      ),
      layout: "flip",
    },
    slide(
      "action",
      de ? "Nächste Schritte" : "Next steps",
      de
        ? "Wer übernimmt den ersten Schritt und wann kommen wir wieder zusammen?"
        : "Who will take the first step, and when will we check in?",
      "",
      discussion,
    ),
  ];
}
