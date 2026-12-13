// KEPT COPY: the page rules of event-log's memoryLogStore (src/testing/log-store.ts: checkLimits and
// take, with bodyBytes from src/json.ts). event-log owns them but exports neither, so this module holds
// the one copy in this package, to be replaced by imports once event-log exports them.
import type { Entry } from "@keel-kit/event-log";
import { InvariantError } from "@keel-kit/result";

/** The size a body counts against a page's maxBytes: its JSON text in UTF-8. */
export function bodyBytes(body: unknown): number {
  return Buffer.byteLength(JSON.stringify(body) ?? "", "utf8");
}

export function checkLimits(o: { limit: number; maxBytes: number }): void {
  if (!Number.isSafeInteger(o.limit) || o.limit < 1)
    throw new InvariantError(`page limit ${o.limit} must be a whole number from 1`);
  if (!(o.maxBytes >= 0))
    throw new InvariantError(`page maxBytes ${o.maxBytes} must be at least 0`);
}

/**
 * Takes entries in order until the limit or the byte budget is reached, and always at least one.
 * `next` yields the candidates in order, chunk by chunk; `more` says whether one was left untaken.
 */
export async function takePage<B>(
  next: (after: Entry<B> | undefined, count: number) => Promise<Entry<B>[]>,
  o: { limit: number; maxBytes: number },
  chunk: number,
): Promise<{ taken: Entry<B>[]; more: boolean }> {
  const taken: Entry<B>[] = [];
  let bytes = 0;
  let last: Entry<B> | undefined;
  for (;;) {
    // One more than still fits, so a full page also learns whether anything follows it.
    const want = Math.min(o.limit - taken.length + 1, chunk);
    const rows = await next(last, want);
    for (const row of rows) {
      const size = bodyBytes(row.body);
      if (taken.length >= o.limit || (taken.length > 0 && bytes + size > o.maxBytes)) {
        return { taken, more: true };
      }
      taken.push(row);
      bytes += size;
    }
    last = rows.at(-1);
    if (rows.length < want || last === undefined) return { taken, more: false };
  }
}
