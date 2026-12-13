// The rules every LogStore shares: how a page is cut (limit, byte budget, at least one entry) and how a
// producer's batch numbers tell a retry from a new batch. memoryLogStore uses them, and so does any other
// store, so every store answers alike.
import { InvariantError } from "@keel-kit/result";
import { bodyBytes } from "./json.ts";
import type { Entry, PageLimits, WriteOptions } from "./types.ts";

/** Throws InvariantError unless limit is a whole number from 1 and maxBytes a number from 0. */
export function checkPageLimits(o: PageLimits): void {
  if (!Number.isSafeInteger(o.limit) || o.limit < 1)
    throw new InvariantError(`page limit ${o.limit} must be a whole number from 1`);
  if (!(o.maxBytes >= 0))
    throw new InvariantError(`page maxBytes ${o.maxBytes} must be at least 0`);
}

/**
 * Takes entries in order until the limit or the byte budget is reached, and always at least one. A body
 * counts its JSON text in UTF-8 against maxBytes. `next` yields the candidates in order, at most `count`
 * after `after` (undefined: from the start), and is asked for one more than still fits, so a full page also
 * learns whether anything follows it; `chunk` caps one ask. `more` says whether one was left untaken.
 */
export async function takePage<B>(
  next: (after: Entry<B> | undefined, count: number) => Promise<readonly Entry<B>[]>,
  o: PageLimits,
  chunk: number,
): Promise<{ taken: Entry<B>[]; more: boolean }> {
  if (!Number.isSafeInteger(chunk) || chunk < 1)
    throw new InvariantError(`page chunk ${chunk} must be a whole number from 1`);
  const taken: Entry<B>[] = [];
  let bytes = 0;
  let last: Entry<B> | undefined;
  for (;;) {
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

/** The producer of a write, its batch checked to be a whole number (InvariantError otherwise). */
export function checkProducer(
  o: WriteOptions | undefined,
): { id: string; batch: number } | undefined {
  const p = o?.producer;
  if (p === undefined) return undefined;
  if (!Number.isSafeInteger(p.batch))
    throw new InvariantError(`producer batch ${p.batch} is not whole`);
  return p;
}

/** Whether a batch is a retry: the producer already landed it or a later one (`last`, undefined for none). */
export function isDuplicateBatch(last: number | undefined, batch: number): boolean {
  return last !== undefined && batch <= last;
}
