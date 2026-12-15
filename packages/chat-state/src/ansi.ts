export interface AnsiRun {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  color?: number;
  background?: number;
}
/** SGR spans, palette indices only. Strip control sequences rather than emitting markup. */
export function parseAnsi(text: string): AnsiRun[] {
  let style: Omit<AnsiRun, "text"> = { bold: false, italic: false, underline: false };
  const runs: AnsiRun[] = [];
  // oxlint-disable-next-line no-control-regex -- ESC introduces terminal color spans
  for (const part of text.split(/(\u001b\[[0-?]*[ -/]*[@-~])/u)) {
    if (!part) continue;
    if (!part.startsWith("\u001b[")) {
      runs.push({ ...style, text: part });
      continue;
    }
    if (!part.endsWith("m")) continue;
    const codes = part.slice(2, -1).split(";").map(Number);
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i] ?? 0;
      if (c === 0) style = { bold: false, italic: false, underline: false };
      if (c === 1 || c === 22) style.bold = c === 1;
      if (c === 3 || c === 23) style.italic = c === 3;
      if (c === 4 || c === 24) style.underline = c === 4;
      if (c === 39) delete style.color;
      if (c === 49) delete style.background;
      if ((c >= 30 && c <= 37) || (c >= 90 && c <= 97)) style.color = c < 90 ? c - 30 : c - 82;
      if ((c >= 40 && c <= 47) || (c >= 100 && c <= 107))
        style.background = c < 100 ? c - 40 : c - 92;
      if (c === 38 || c === 48) {
        const mode = codes[++i];
        if (mode === 2) i += 3;
        else if (mode === 5) {
          const n = codes[++i];
          if (n !== undefined && n >= 0 && n <= 255) style[c === 38 ? "color" : "background"] = n;
        }
      }
    }
  }
  return runs;
}
