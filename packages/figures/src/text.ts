// Text without a DOM: its width, and how it breaks into lines.

/** The width of a text in px at a font size and weight. */
export type MeasureText = (text: string, size: number, weight: number) => number;

/**
 * A deliberately wide estimate for sans-serif fonts, so that a label which fits here fits in the real font.
 * A project that can measure its own font passes its own function.
 */
export const estimateText: MeasureText = (text, size, weight) => {
  let em = 0;
  for (const c of text) {
    if ((c.codePointAt(0) ?? 0) >= 0x2e80) em += 1.05;
    else if (/[ilj.,:;'|!]/.test(c)) em += 0.34;
    else if (/[\srtf()/]/.test(c)) em += 0.44;
    else if (/[mwMW%@]/.test(c)) em += 0.96;
    else em += /\p{Lu}/u.test(c) ? 0.78 : 0.64;
  }
  return em * size * (weight >= 600 ? 1.06 : 1);
};

/** Breaks at spaces, and inside a word only when the word alone is too wide. Never drops a character. */
export function wrapText(text: string, width: number, widthOf: (s: string) => number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter((w) => w !== "")) {
    const longer = line === "" ? word : `${line} ${word}`;
    if (widthOf(longer) <= width) {
      line = longer;
      continue;
    }
    if (line !== "") lines.push(line);
    line = "";
    for (const c of word) {
      if (line !== "" && widthOf(line + c) > width) {
        lines.push(line);
        line = "";
      }
      line += c;
    }
  }
  if (line !== "") lines.push(line);
  return lines;
}
