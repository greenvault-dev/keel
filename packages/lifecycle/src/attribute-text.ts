// A LOCAL COPY, pending one shared owner: escaping text for a quoted HTML or XML attribute value. icons
// escapes SVG attribute text with its own rules; both belong on one neutral helper in a foundation package
// that build (browser-safe) and icons may import. Until it exists, this module is the only place in
// lifecycle that escapes markup, and nothing outside build.ts uses it.

const ATTRIBUTE_ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  '"': "&quot;",
  "'": "&#39;",
  "<": "&lt;",
  ">": "&gt;",
};

/** The text with &, ", ', < and > escaped, safe inside a single- or double-quoted attribute value. */
export function escapeAttribute(text: string): string {
  return text.replace(/[&"'<>]/g, (c) => ATTRIBUTE_ESCAPES[c] ?? c);
}
