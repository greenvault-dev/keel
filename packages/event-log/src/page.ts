// The rules every LogStore shares: how a page is cut (limit, byte budget, at least one entry), how a
// producer's batch numbers tell a retry from a new batch, and which names, body strings and bounds a store
// refuses. memoryLogStore uses them, and so does any other store, so every store answers alike.
import { InvariantError } from "@keel-kit/result";
import { bodyBytes, utf8Length } from "./json.ts";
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

/**
 * The producer of a write, its id checked as checkName does and its batch to be a whole number
 * (InvariantError otherwise).
 */
export function checkProducer(
  o: WriteOptions | undefined,
): { id: string; batch: number } | undefined {
  const p = o?.producer;
  if (p === undefined) return undefined;
  checkName(p.id, "a producer id");
  if (!Number.isSafeInteger(p.batch))
    throw new InvariantError(`producer batch ${p.batch} is not whole`);
  return p;
}

/**
 * The most UTF-8 bytes of a scope, a key or a producer id, in every store. A database keeps each in an
 * index (Postgres refuses an index row over 2704 bytes, and two of these share one), and the bound keeps a
 * wake hint that carries a scope small.
 */
export const MAX_NAME_BYTES = 1024;

/** Whether every store keeps the string as written: no U+0000 (Postgres text refuses it) and no lone surrogate. */
export function isStorableText(s: string): boolean {
  return s.isWellFormed() && !s.includes("\u0000");
}

/**
 * What is wrong with a scope, a key or a producer id, or undefined when it is a name every store holds: a
 * non-empty string of at most MAX_NAME_BYTES bytes in UTF-8, without U+0000 or a lone surrogate. The
 * answer reads after the name of the value, as in "must be a non-empty string". checkName throws it; a
 * handler that takes names from outside reports it on its own wire.
 */
export function nameProblem(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0) return "must be a non-empty string";
  if (!isStorableText(value)) return "may not hold U+0000 or a lone surrogate";
  if (utf8Length(value) > MAX_NAME_BYTES) return `is longer than ${MAX_NAME_BYTES} bytes in UTF-8`;
  return undefined;
}

/**
 * Checks a scope, a key or a producer id and returns it, by nameProblem's rule. Anything else is a bug:
 * InvariantError naming `what`.
 */
export function checkName(value: string, what: string): string {
  const problem = nameProblem(value);
  if (problem !== undefined) throw new InvariantError(`${what} ${problem}`);
  return value;
}

/** checkName for a scope. */
export function checkScope(scope: string): string {
  return checkName(scope, "a scope");
}

/**
 * The path, below `body`, of its first string or property name that some store cannot keep as written
 * (U+0000 or a lone surrogate), or undefined when every one is storable. A property name's path ends at
 * that name.
 */
export function unstorableTextAt(body: unknown): (string | number)[] | undefined {
  const walk = (v: unknown, path: (string | number)[]): (string | number)[] | undefined => {
    if (typeof v === "string") return isStorableText(v) ? undefined : path;
    if (Array.isArray(v)) {
      for (const [i, item] of v.entries()) {
        const at = walk(item, [...path, i]);
        if (at !== undefined) return at;
      }
      return undefined;
    }
    if (typeof v === "object" && v !== null)
      for (const [k, item] of Object.entries(v)) {
        if (!isStorableText(k)) return [...path, k];
        const at = walk(item, [...path, k]);
        if (at !== undefined) return at;
      }
    return undefined;
  };
  return walk(body, []);
}

/**
 * Checks that every string in a body, property names included, is one every store keeps as written
 * (unstorableTextAt finds none). Anything else is a bug: InvariantError naming `what`.
 */
export function checkBodyText(body: unknown, what = "a body"): void {
  if (unstorableTextAt(body) !== undefined)
    throw new InvariantError(`${what} holds a string with U+0000 or a lone surrogate`);
}

/** A seq or pos bound (read's after, window's beforePos, prune's before.seq): a safe integer, else InvariantError. */
export function checkWhole(n: number, what: string): number {
  if (!Number.isSafeInteger(n)) throw new InvariantError(`${what} ${n} is not a whole number`);
  return n;
}

/** A time in epoch ms (prune's before.at): a finite number, else InvariantError. */
export function checkFinite(n: number, what: string): number {
  if (typeof n !== "number" || !Number.isFinite(n))
    throw new InvariantError(`${what} ${n} is not a finite number`);
  return n;
}

/** Whether a batch is a retry: the producer already landed it or a later one (`last`, undefined for none). */
export function isDuplicateBatch(last: number | undefined, batch: number): boolean {
  return last !== undefined && batch <= last;
}
