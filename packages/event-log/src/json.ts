// JSON size and field helpers shared by the store fake, the planner and the reader. Not exported from the
// root. Deep equality is base's jsonEqual.

/** The UTF-8 length of a string, counted without TextEncoder. */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        n += 4;
        i += 1;
      } else n += 3;
    } else n += 3;
  }
  return n;
}

/** The size a body counts against a page's maxBytes: its JSON text in UTF-8. */
export function bodyBytes(body: unknown): number {
  return utf8Length(JSON.stringify(body) ?? "");
}

/** A string-valued top-level field of a body, or undefined. */
export function fieldText(body: unknown, field: string): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const v: unknown = Reflect.get(body, field);
  return typeof v === "string" ? v : undefined;
}
